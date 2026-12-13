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
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, perf_counter, sleep

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "zkml-service/src"), str(ROOT / "scripts")]
from demo_local import GPU_PYTHON, gpu_prover_env, local_anvil, rpc
from ezkl_utils import (ARTIFACTS, create_proof, encode_calldata, file_digest, last_proof_telemetry,
                        maybe_await, requested_device, run_step, verify_file, write_json)

MODELS = {"Small": (16, 8), "Medium": (32, 16), "Large": (64, 32)}
TARGETS = ("resources", "accuracy")
SCALES = (6, 8, 10)
RESULTS = Path(os.environ.get("BENCH_RESULTS_DIR", ROOT / "benchmarks/results")).resolve()
BUNDLES = ROOT / ".cache/paired-bundles"


async def prove_worker(bundle, work):
    # A new interpreter per trial isolates the prover from training and EVM compiler memory.
    from ezkl_utils import ezkl

    start = perf_counter()
    await run_step(ezkl.prove, witness=work / "witness.json", model=bundle / "network.compiled",
                   pk_path=bundle / "pk.key", proof_path=work / "proof.json", srs_path=bundle / "kzg.srs")
    ms = (perf_counter() - start) * 1000
    write_json(work / "prover.json", {"prove_ms": ms, "peak_rss_mb": peak_rss_mb()})


def peak_rss_mb():
    status = Path("/proc/self/status").read_text().splitlines()
    kib = int(next(line for line in status if line.startswith("VmHWM:")).split()[1])
    return kib * 1024 / 1_000_000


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
    from ezkl_utils import ezkl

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
    from ezkl_utils import ezkl

    write_json(work / "input.json", {"input_data": [features.tolist()]})
    await run_step(ezkl.gen_witness, data=work / "input.json", model=bundle / "network.compiled", output=work / "witness.json")
    subprocess.run([sys.executable, __file__, "--prove", str(bundle), str(work)], check=True)
    proof = work / "proof.json"
    assert await verify_file(bundle, proof) is True
    packet = await encode_calldata(proof, work / "calldata.bin")
    snark = json.loads(proof.read_text())
    return {**json.loads((work / "prover.json").read_text()), "proof_bytes": len(snark["proof"]),
            "calldata_bytes": len(packet), **measure_onchain(packet, snark["instances"][0][0], url, sender, address)}


def measure_onchain(packet, first_instance, url, sender, address):
    tx = {"from": sender, "to": address, "data": "0x" + packet.hex()}
    if int(rpc(url, "eth_call", [tx, "latest"]), 16) != 1:
        raise RuntimeError("Anvil verifier rejected the original proof")
    estimate, receipt = transact(url, tx)
    gas = int(receipt["gasUsed"], 16)
    if gas <= 100_000:
        raise RuntimeError("Verifier receipt gas is below the expected range")
    # Flip one public-input byte, preserving the very same proof and verifier.
    array_start = 4 + int.from_bytes(packet[36:68], "big")
    if int.from_bytes(packet[array_start:array_start + 32], "big") != 14:
        raise RuntimeError("Verifier calldata does not contain 14 public instances")
    first_input = array_start + 32
    if int.from_bytes(packet[first_input:first_input + 32], "big") != int.from_bytes(bytes.fromhex(first_instance), "little"):
        raise RuntimeError("Verifier calldata differs from the first native public instance")
    altered = bytearray(packet)
    altered[first_input + 31] ^= 1
    try:
        accepted = int(rpc(url, "eth_call", [{**tx, "data": "0x" + altered.hex()}, "latest"]), 16)
    except RuntimeError as exc:
        if "revert" not in str(exc).lower():
            raise
    else:
        if accepted != 0:
            raise RuntimeError("Anvil verifier accepted a changed public input")
    return {"estimate_gas": estimate, "receipt_gas": gas, "verify_tx": receipt["transactionHash"]}


def circuit_digests(bundle):
    config = json.loads((bundle / "settings.json").read_text())
    # The setup timestamp and JSON object key order have no circuit semantics.
    config.pop("timestamp", None)
    config_hash = sha256(json.dumps(config, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return {"onnx_sha256": file_digest(bundle / "network.onnx"), "settings_config_sha256": config_hash,
            "vk_sha256": file_digest(bundle / "vk.key"), "srs_sha256": file_digest(bundle / "kzg.srs"),
            "verifier_sha256": file_digest(bundle / "Halo2Verifier.sol")}


async def sweep():
    import numpy as np
    from ezkl_utils import ezkl
    from setup_ezkl import setup
    from train_and_export import train_and_export

    if not Path("/proc/self/status").exists():
        raise RuntimeError("Prover peak RSS measurement requires Linux or WSL2 /proc")
    if requested_device() != "cpu" or any(key in os.environ for key in ("ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR")):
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
                        digests = circuit_digests(bundle)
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


def check_bundle(bundle, reference):
    if not (bundle / "pk.key").is_file() or not (bundle / "network.compiled").is_file():
        raise RuntimeError(f"Incomplete paired bundle: {bundle}")
    digests = circuit_digests(bundle)
    for field in ("onnx_sha256", "vk_sha256", "verifier_sha256"):
        if not re.fullmatch(r"[0-9a-f]{64}", digests[field]):
            raise RuntimeError(f"{bundle}: invalid {field}")
    settings = json.loads((bundle / "settings.json").read_text())["run_args"]
    proof = json.loads((bundle / "proof.json").read_text())
    stable_fields = {
        "settings_config_sha256": digests["settings_config_sha256"],
        "srs_sha256": digests["srs_sha256"],
        "proof_bytes": len(proof["proof"]),
        "calldata_bytes": (bundle / "calldata.bin").stat().st_size,
        "logrows": settings["logrows"],
        "input_scale": settings["input_scale"],
        "param_scale": settings["param_scale"],
        "rebase_multiplier": settings["scale_rebase_multiplier"],
    }
    changed = [field for field, value in stable_fields.items() if str(value) != str(reference[field])]
    if changed:
        raise RuntimeError(f"{bundle}: fields differ from CPU reference: {', '.join(changed)}")
    return digests


async def prepare_bundles(directory, references):
    from setup_ezkl import setup
    from train_and_export import train_and_export

    srs = directory / "srs"
    srs.mkdir(parents=True, exist_ok=True)
    for source in (ARTIFACTS / "srs").glob("kzg*.srs"):
        if not (srs / source.name).is_file():
            with TemporaryDirectory(dir=srs) as temporary:
                copy = Path(temporary) / source.name
                shutil.copyfile(source, copy)
                os.replace(copy, srs / source.name)
    for model, hidden in MODELS.items():
        root = directory / model
        root.mkdir(parents=True, exist_ok=True)
        heldout = root / "heldout.npz"
        missing = [target for target in TARGETS if not (root / target).exists()]
        existing_onnx = {
            check_bundle(root / target, references[model, target])["onnx_sha256"]
            for target in TARGETS if target not in missing
        }
        if len(existing_onnx) > 1:
            raise RuntimeError(f"{model}: onnx_sha256 differs across calibration targets")
        if missing or not heldout.is_file():
            with TemporaryDirectory(prefix="build-", dir=root) as temporary:
                stage = Path(temporary)
                (stage / "srs").symlink_to(srs, target_is_directory=True)
                training = train_and_export(stage, hidden, heldout_path=stage / "heldout.npz")
                onnx_digest = training["onnxSha256"]
                if existing_onnx and onnx_digest not in existing_onnx:
                    raise RuntimeError(f"{model}: exported onnx_sha256 differs from the persisted bundle")
                for target in missing:
                    print(f"Building {model}/{target}", flush=True)
                    generated = await setup(stage, stage / "Halo2Verifier.sol", target=target, scales=SCALES)
                    if check_bundle(generated, references[model, target])["onnx_sha256"] != onnx_digest:
                        raise RuntimeError(f"{model}/{target}: bundle onnx_sha256 differs from the local export")
                    generated.rename(root / target)
                if not heldout.is_file():
                    os.replace(stage / "heldout.npz", heldout)


async def paired_worker(bundle, heldout, work, phase, repeats):
    import numpy as np

    device = requested_device()
    samples = (4537, 3125, 59)
    with np.load(heldout) as dataset:
        indices = dataset["indices"].tolist()
        features = {index: dataset["features"][indices.index(index)].tolist() for index in samples}
    if phase == "warm":
        warmup = work / "warmup"
        warmup.mkdir()
        await create_proof(bundle, features[samples[0]], warmup)
        if path := last_proof_telemetry()["trace_path"]:
            Path(path).unlink()
        schedule = [(repeat, index) for repeat in range(1, repeats + 1) for index in samples]
    else:
        schedule = [(0, samples[0])]

    measurements = []
    for repeat, index in schedule:
        trial = work / f"{repeat}-{index}"
        trial.mkdir()
        elapsed = await create_proof(bundle, features[index], trial)
        rss = peak_rss_mb()
        telemetry = last_proof_telemetry()
        if device == "gpu" and (telemetry["active_device"] != "CUDA" or telemetry["cuda_kernel_count"] <= 0):
            raise RuntimeError("GPU trial ran without CUDA kernels on an active CUDA device")
        proof = trial / "proof.json"
        if await verify_file(bundle, proof) is not True:
            raise RuntimeError(f"{phase}/{repeat}/{index}: native verification failed")
        snark = json.loads(proof.read_text())
        packet = await encode_calldata(proof, trial / "calldata.bin")
        snark["proof"][-1] ^= 1
        tampered = trial / "tampered.json"
        write_json(tampered, {"proof": snark["proof"], "instances": snark["instances"]})
        try:
            rejected = await verify_file(bundle, tampered) is False
        except (RuntimeError, ValueError):
            rejected = True
        if not rejected:
            raise RuntimeError(f"{phase}/{repeat}/{index}: native verifier accepted a changed proof byte")
        measurements.append({
            "phase": phase, "repeat": repeat, "test_index": index, "prove_ms": elapsed, "peak_rss_mb": rss,
            "peak_vram_mb": telemetry["vram_peak_used_mb"] if device == "gpu" else 0,
            "vram_peak_delta_mb": telemetry["vram_peak_delta_mb"] if device == "gpu" else 0,
            "cuda_kernel_count": telemetry["cuda_kernel_count"], "cuda_kernel_ms": telemetry["cuda_kernel_ms"],
            "active_device": telemetry["active_device"], "proof_bytes": len(snark["proof"]),
            "calldata_bytes": len(packet), "native_valid": True, "native_tamper_rejected": True,
            "profiler_trace": telemetry["trace_path"] or "", "first_instance": snark["instances"][0][0],
        })
    write_json(work / "measurements.json", measurements)


async def paired_sweep(paired_dir, bundle_dir, gpu_python, devices, repeats):
    from check_results import REFERENCE_CSV, paired_summary, reference_configs, validate_paired_trial

    paired_dir, bundle_dir = paired_dir.resolve(), bundle_dir.resolve()
    reference_dir = REFERENCE_CSV.parent.resolve()
    if paired_dir.is_relative_to(reference_dir) or bundle_dir.is_relative_to(reference_dir):
        raise ValueError("Paired outputs must be outside the CPU reference directory")
    if not Path("/proc/self/status").exists():
        raise RuntimeError("Prover peak RSS measurement requires Linux or WSL2 /proc")
    env = dict(os.environ, PATH=str(ROOT / ".tools/foundry") + os.pathsep + os.environ["PATH"])
    cpu = dict(env, VERIPAY_PROVER_DEVICE="cpu")
    for name in ("ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR", "VERIPAY_CUDA_TRACE_DIR"):
        cpu.pop(name, None)
    os.environ["VERIPAY_PROVER_DEVICE"] = "cpu"
    references = reference_configs()
    await prepare_bundles(bundle_dir, references)
    paired_dir.mkdir(parents=True, exist_ok=True)
    profiler = paired_dir / "profiler"
    if "gpu" in devices:
        if profiler.resolve().parent != paired_dir or profiler.is_symlink():
            raise ValueError("Profiler output must be inside the paired directory")
        profiler.mkdir(exist_ok=True)

    rows = []
    with TemporaryDirectory(prefix="paired-", dir=paired_dir) as temporary:
        work = Path(temporary)
        with local_anvil(work, cpu) as url:
            sender = rpc(url, "eth_accounts")[0]
            addresses = {}
            bundle_digests = {}
            for device in devices:
                python = sys.executable if device == "cpu" else str(gpu_python.absolute())
                worker_env = cpu if device == "cpu" else gpu_prover_env(python, env, profiler)
                for (model, target), reference in references.items():
                    model_dir = bundle_dir / model
                    bundle = model_dir / target
                    digests = check_bundle(bundle, reference)
                    key = model, target
                    if bundle_digests.setdefault(key, digests) != digests:
                        raise RuntimeError(f"{model}/{target}: persisted bundle digests differ across devices")
                    if key not in addresses:
                        addresses[key] = deploy_verifier(bundle / "Halo2Verifier.sol", url, sender)
                    for phase in ("cold", "warm"):
                        print(f"Measuring {device} {model}/{target} {phase}", flush=True)
                        trial = work / f"{device}-{model}-{target}-{phase}"
                        trial.mkdir()
                        subprocess.run([python, __file__, "--paired-worker", str(bundle),
                                        str(model_dir / "heldout.npz"), str(trial), phase, str(repeats)],
                                       env=worker_env, check=True)
                        for observation in json.loads((trial / "measurements.json").read_text()):
                            packet = (trial / f"{observation['repeat']}-{observation['test_index']}" / "calldata.bin").read_bytes()
                            onchain = measure_onchain(packet, observation.pop("first_instance"), url, sender, addresses[key])
                            if trace := observation["profiler_trace"]:
                                observation["profiler_trace"] = Path(trace).resolve().relative_to(paired_dir).as_posix()
                            row = {"device": device, "model": model, "target": target, **digests, **observation,
                                   **onchain, "onchain_valid": True, "onchain_tamper_rejected": True}
                            validate_paired_trial(row, paired_dir, reference)
                            rows.append(row)
        csv_name, json_name = "zkml_paired_bench.csv", "zkml_paired_summary.json"
        with (work / csv_name).open("w", newline="") as raw:
            writer = csv.DictWriter(raw, fieldnames=rows[0], lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        write_json(work / json_name, paired_summary(rows))
        for name in (csv_name, json_name):
            os.replace(work / name, paired_dir / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prove", nargs=2, type=Path, metavar=("BUNDLE", "WORK"), help=argparse.SUPPRESS)
    mode.add_argument("--check-models", type=Path, nargs="?", const=ROOT / "benchmarks/results", metavar="REFERENCE",
                      help="only retrain and compare ONNX digests with a results directory (default: repository results)")
    mode.add_argument("--paired-worker", nargs=5, help=argparse.SUPPRESS)
    mode.add_argument("--paired-dir", type=Path)
    parser.add_argument("--bundle-dir", type=Path)
    parser.add_argument("--gpu-python", type=Path)
    parser.add_argument("--repeats", type=int)
    parser.add_argument("--devices")
    options = parser.parse_args()
    if options.paired_dir is None and any(value is not None for value in (
        options.bundle_dir, options.gpu_python, options.repeats, options.devices,
    )):
        parser.error("--bundle-dir, --gpu-python, --repeats and --devices require --paired-dir")
    if options.check_models:
        check_models(options.check_models)
    elif options.prove:
        asyncio.run(prove_worker(*options.prove))
    elif options.paired_worker:
        bundle, heldout, work, phase, repeats = options.paired_worker
        asyncio.run(paired_worker(Path(bundle), Path(heldout), Path(work), phase, int(repeats)))
    elif options.paired_dir:
        devices = options.devices.split(",") if options.devices is not None else ["cpu", "gpu"]
        repeats = options.repeats if options.repeats is not None else 5
        if repeats < 1 or not set(devices) <= {"cpu", "gpu"} or len(set(devices)) != len(devices):
            parser.error("--repeats must be positive and --devices must name cpu, gpu, or both")
        asyncio.run(paired_sweep(options.paired_dir, options.bundle_dir or BUNDLES,
                                 options.gpu_python or GPU_PYTHON, sorted(devices), repeats))
    else:
        asyncio.run(sweep())
