"""Train three models, evaluate their actual EZKL witnesses and mine verification transactions."""
import argparse
import asyncio
from concurrent.futures import ProcessPoolExecutor
import csv
from hashlib import sha256
import json
from multiprocessing import get_context
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, perf_counter, sleep

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "zkml-service/src"), str(ROOT / "scripts")]
from demo_local import local_anvil, rpc
from ezkl_utils import ARTIFACTS, encode_calldata, ezkl, file_digest, maybe_await, run_step, verify_file, write_json

MODELS = {"Small": (16, 8), "Medium": (32, 16), "Large": (64, 32)}
TARGETS = ("resources", "accuracy")
SCALES = (6, 8, 10)
RESULTS = Path(os.environ.get("BENCH_RESULTS_DIR", ROOT / "benchmarks/results")).resolve()


async def prove_worker(bundle, work):
    # A new interpreter per trial isolates the prover from training and EVM compiler memory.
    start = perf_counter()
    await run_step(ezkl.prove, witness=work / "witness.json", model=bundle / "network.compiled",
                   pk_path=bundle / "pk.key", proof_path=work / "proof.json", srs_path=bundle / "kzg.srs")
    ms = (perf_counter() - start) * 1000
    status = Path("/proc/self/status").read_text().splitlines()
    kib = int(next(line for line in status if line.startswith("VmHWM:")).split()[1])
    write_json(work / "prover.json", {"prove_ms": ms, "peak_rss_mb": kib * 1024 / 1_000_000})


def transact(url, tx):
    estimate = int(rpc(url, "eth_estimateGas", [tx]), 16)
    tx_hash = rpc(url, "eth_sendTransaction", [{**tx, "gas": hex(estimate)}])
    deadline = monotonic() + 30
    while monotonic() < deadline:
        receipt = rpc(url, "eth_getTransactionReceipt", [tx_hash])
        if receipt:
            if receipt["status"] != "0x1":
                raise RuntimeError(f"Anvil transaction reverted: {tx_hash}")
            return estimate, receipt
        sleep(0.02)
    raise TimeoutError(f"Anvil did not mine {tx_hash}")


def deploy_verifier(source, url, sender):
    solc = ROOT / ".tools/solc/solc"
    binary = subprocess.check_output([str(solc) if solc.exists() else "solc", "--optimize", "--optimize-runs", "200",
                                      "--evm-version", "cancun", "--combined-json", "bin", source.name], cwd=source.parent)
    code = json.loads(binary)["contracts"][source.name + ":Halo2Verifier"]["bin"]
    _, receipt = transact(url, {"from": sender, "data": "0x" + code})
    address = receipt["contractAddress"]
    assert rpc(url, "eth_getCode", [address, "latest"]) != "0x"
    return address


def witness_logits(bundle, rows, scale):
    # Independent forward passes use the compiled circuit and return its field elements directly.
    os.environ["RAYON_NUM_THREADS"] = "1"

    async def forward():
        logits = []
        for features in rows:
            witness = await run_step(ezkl.gen_witness, data=json.dumps({"input_data": [features]}),
                                     model=bundle / "network.compiled", output=None)
            values, = witness["outputs"]
            logits.append([await maybe_await(ezkl.felt_to_float(value, scale)) for value in values])
        return logits

    return asyncio.run(forward())


def evaluate(bundle, dataset):
    import numpy as np
    from scipy.special import softmax
    from sklearn.metrics import accuracy_score, roc_auc_score

    labels, floats = dataset["labels"], dataset["probabilities"]
    workers = min(4, len(os.sched_getaffinity(0)))
    scale, = json.loads((bundle / "settings.json").read_text())["model_output_scales"]
    with ProcessPoolExecutor(workers, mp_context=get_context("spawn")) as pool:
        jobs = [pool.submit(witness_logits, bundle, part.tolist(), scale)
                for part in np.array_split(dataset["features"], workers)]
        logits = np.concatenate([job.result() for job in jobs])
    assert logits.shape == floats.shape == (len(labels), 2) and np.isfinite(logits).all()
    q_acc = accuracy_score(labels, logits.argmax(axis=1))
    q_auc = roc_auc_score(labels, softmax(logits, axis=1)[:, 1])
    f_acc = accuracy_score(labels, floats.argmax(axis=1))
    f_auc = roc_auc_score(labels, floats[:, 1])
    return {"heldout_n": len(labels), "float_accuracy": f_acc, "circuit_accuracy": q_acc,
            "accuracy_loss": f_acc - q_acc, "float_auc": f_auc, "circuit_auc": q_auc, "auc_loss": f_auc - q_auc}


async def measure_trial(bundle, work, features, url, sender, address):
    write_json(work / "input.json", {"input_data": [features.tolist()]})
    await run_step(ezkl.gen_witness, data=work / "input.json", model=bundle / "network.compiled", output=work / "witness.json")
    subprocess.run([sys.executable, __file__, "--prove", str(bundle), str(work)], check=True)
    proof = work / "proof.json"
    assert await verify_file(bundle, proof) is True
    packet = await encode_calldata(proof, work / "calldata.bin")
    tx = {"from": sender, "to": address, "data": "0x" + packet.hex()}
    assert int(rpc(url, "eth_call", [tx, "latest"]), 16) == 1
    estimate, receipt = transact(url, tx)
    gas = int(receipt["gasUsed"], 16)
    assert gas > 100_000
    # Flip one public-input byte, preserving the very same proof and verifier.
    array_start = 4 + int.from_bytes(packet[36:68], "big")
    assert int.from_bytes(packet[array_start:array_start + 32], "big") == 14
    first_input = array_start + 32
    instances, = json.loads(proof.read_text())["instances"]
    assert int.from_bytes(packet[first_input:first_input + 32], "big") == int.from_bytes(bytes.fromhex(instances[0]), "little")
    altered = bytearray(packet)
    altered[first_input + 31] ^= 1
    try:
        accepted = int(rpc(url, "eth_call", [{**tx, "data": "0x" + altered.hex()}, "latest"]), 16)
    except RuntimeError as exc:
        if "revert" not in str(exc).lower():
            raise
    else:
        assert accepted == 0, "verifier accepted a changed public input"
    return {**json.loads((work / "prover.json").read_text()), "proof_bytes": len(json.loads(proof.read_text())["proof"]),
            "calldata_bytes": len(packet), "estimate_gas": estimate, "receipt_gas": gas, "verify_tx": receipt["transactionHash"]}


async def sweep():
    import numpy as np
    from setup_ezkl import setup
    from train_and_export import train_and_export

    if not Path("/proc/self/status").exists():
        raise RuntimeError("Prover peak RSS measurement requires Linux or WSL2 /proc")
    if any(key in os.environ for key in ("ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR")):
        raise RuntimeError("Unset ICICLE GPU environment options for the CPU reference sweep")
    env = dict(os.environ, PATH=str(ROOT / ".tools/foundry") + os.pathsep + os.environ["PATH"])
    cache = ROOT / ".cache"
    cache.mkdir(exist_ok=True)
    srs = ARTIFACTS / "srs"
    srs.mkdir(parents=True, exist_ok=True)
    RESULTS.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=cache) as tmp, TemporaryDirectory(dir=RESULTS) as output:
        work = Path(tmp)
        with local_anvil(work, env) as url, (Path(output) / "zkml_bench.csv").open("w", newline="") as raw:
            sender = rpc(url, "eth_accounts")[0]
            writer = None
            for name, hidden in MODELS.items():
                root = work / name
                root.mkdir()
                (root / "srs").symlink_to(srs, target_is_directory=True)
                training = train_and_export(root, hidden, heldout_path=root / "heldout.npz")
                with np.load(root / "heldout.npz") as dataset:
                    for target in TARGETS:
                        print(f"Measuring {name}/{target}", flush=True)
                        source = root / "Halo2Verifier.sol"
                        bundle = await setup(root, source, target=target, scales=SCALES)
                        config = json.loads((bundle / "settings.json").read_text())
                        settings = config["run_args"]
                        # The setup timestamp and JSON object key order have no circuit semantics.
                        config.pop("timestamp", None)
                        config_hash = sha256(json.dumps(config, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
                        digests = {"settings_config_sha256": config_hash, "vk_sha256": file_digest(bundle / "vk.key"),
                                   "srs_sha256": file_digest(bundle / "kzg.srs"), "verifier_sha256": file_digest(source)}
                        address = deploy_verifier(source, url, sender)
                        quality = evaluate(bundle, dataset)
                        assert quality["float_accuracy"] == training["testAccuracy"] and quality["float_auc"] == training["testAuc"]
                        for i in (0, len(dataset["labels"]) // 2, len(dataset["labels"]) - 1):
                            measured = await measure_trial(bundle, work, dataset["features"][i], url, sender, address)
                            row = {"device": "cpu", "ezkl_version": ezkl.__version__, "rayon_threads": os.environ["RAYON_NUM_THREADS"],
                                   "model": name, "architecture": f"12-{hidden[0]}-{hidden[1]}-2", "target": target,
                                   "logrows": settings["logrows"], "input_scale": settings["input_scale"],
                                   "param_scale": settings["param_scale"], "onnx_sha256": training["onnxSha256"],
                                   "rebase_multiplier": settings["scale_rebase_multiplier"], **digests,
                                   "test_index": int(dataset["indices"][i]),
                                   **quality, **measured}
                            if writer is None:
                                writer = csv.DictWriter(raw, fieldnames=row, lineterminator="\n")
                                writer.writeheader()
                            writer.writerow(row)
                            print(f"{name}/{target} test={row['test_index']} prove={row['prove_ms']:.1f}ms "
                                  f"peak={row['peak_rss_mb']:.2f}MB gas={row['receipt_gas']}", flush=True)
        os.replace(Path(output) / "zkml_bench.csv", RESULTS / "zkml_bench.csv")


def check_models(reference):
    """Compare fresh exports before paying the cost of compilation, proving and EVM execution."""
    from check_results import zk_trials
    from train_and_export import train_and_export

    trials = zk_trials(reference)
    differences = []
    with TemporaryDirectory() as tmp:
        for model, hidden in MODELS.items():
            expected = {r["onnx_sha256"] for (name, _, _), r in trials.items() if name == model}
            root = Path(tmp) / model
            train_and_export(root, hidden)
            actual = file_digest(root / "network.onnx")
            if expected != {actual}:
                differences.append(f"{model}: expected {sorted(expected)}, exported {actual}")
    if differences:
        raise ValueError("ONNX exports differ from the reference. Keep benchmark outputs separate.\n"
                         + "\n".join(differences))
    print(f"ONNX exports match all {len(MODELS)} reference models. Circuit and payment checks are separate.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prove", nargs=2, type=Path, metavar=("BUNDLE", "WORK"), help=argparse.SUPPRESS)
    mode.add_argument("--check-models", type=Path, nargs="?", const=ROOT / "benchmarks/results", metavar="REFERENCE",
                      help="only retrain and compare ONNX digests with a results directory (default: repository results)")
    options = parser.parse_args()
    if options.check_models:
        check_models(options.check_models)
    else:
        asyncio.run(prove_worker(*options.prove) if options.prove else sweep())
