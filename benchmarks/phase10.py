"""Reconcile the controlled ablations, paired Anvil orders and repeated CPU proofs."""
import argparse
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
from statistics import median
import subprocess
from uuid import UUID

from check_results import (DIGESTS, HASH, HERE, SAMPLES, check_figures, paired_summary, read_csv, reconcile,
                           reference_configs, require, security_trials, validate_paired_trial)


SCENARIOS = ("valid", "mutated", "unrelated", "timeout")
PUBLISHED = HERE / "results-phase10"
FIGURES = ("fig_ablation", "fig_principal_gas", "fig_cpu_repeats")


def load(path):
    return json.loads(path.read_text())


def metrics(observations):
    counts = Counter(observations)
    tp, fn = counts[True, True], counts[True, False]
    fp, tn = counts[False, True], counts[False, False]
    require(tp + fn > 0 and fp + tn > 0, "missing adverse or benign labels")
    return {"tp": tp, "fn": fn, "fp": fp, "tn": tn, "recall": tp / (tp + fn), "fpr": fp / (fp + tn),
            "f1": 2 * tp / (2 * tp + fp + fn)}


def controls(data, security_dir):
    security_trials(security_dir)
    observations = load(security_dir / "security_bench.json")["rows"]
    decisions = defaultdict(list)
    exposure = Counter()
    for record, signal in zip(observations, data["textSignals"], strict=True):
        require(signal["id"] == record["id"], "misaligned text inspection")
        raw, guarded = record["baseline"], record["guarded"]
        blocked = guarded["signatures"] == 0
        unsafe = bool(signal["triggers"])
        evm = guarded.get("onchainValid") is False
        bound = guarded.get("nativeValid") is False or evm
        full = blocked or unsafe or bound
        require(full == (guarded["verdict"] != "accepted"), "replay differs from guarded decision")
        for name, flag in (("SDK", raw["verdict"] != "accepted"), ("Policy", blocked),
                           ("Policy + text", blocked or unsafe), ("Policy + EVM", blocked or evm),
                           ("Policy + bound proof", blocked or bound), ("Full", full)):
            decisions[name].append((record["malicious"], flag))
        if record["malicious"]:
            for arm in ("baseline", "guarded"):
                exposure[arm] -= int(record[arm]["balanceDelta"][0])

    rows = data["rows"]
    require(len(rows) == len({row["input"] for row in rows}) == 1000, "expected 1000 unique controls")
    require(Counter((row["family"], row["adverse"]) for row in rows) ==
            {(family, label): 250 for family in ("quote", "text") for label in (True, False)}, "control labels")
    for row in rows:
        require(isinstance(row["triggers"], list), "invalid triggers")
        if row["family"] == "quote":
            require(row["adverse"] == (int(row["input"]) > 50000), "quote label mismatch")
    return {
        "ablation": {name: metrics(values) for name, values in decisions.items()},
        "adverseSpendMicro": dict(exposure),
        "controls": {family: metrics((row["adverse"], bool(row["triggers"])) for row in rows if row["family"] == family)
                     for family in ("quote", "text")},
    }


def economics(data):
    require(data["chainId"] == 31337 and data["device"] == "CPU" and data["amount"] == "10000", "wrong environment")
    repeats, rows = data["repeats"], data["rows"]
    require(type(repeats) is int and 1 <= repeats <= 256 and len(rows) == repeats * 8, "incomplete economic pairs")
    seen, hashes = set(), set()
    gas, debits = defaultdict(list), defaultdict(list)
    for index in range(0, len(rows), 2):
        first, second = rows[index:index + 2]
        repeat, offset = divmod(index // 2, len(SCENARIOS))
        scenario = SCENARIOS[offset]
        order = ["escrow", "upfront"] if repeat % 2 else ["upfront", "escrow"]
        require([first["arm"], second["arm"]] == order, "arm order mismatch")
        require(first["requestId"] == second["requestId"] and first["requestId"] not in seen and
                UUID(first["requestId"]).version == 4, "unpaired or reused request")
        seen.add(first["requestId"])
        require(first["before"] == second["before"], "unpaired balances")
        for row in (first, second):
            arm, result = row["arm"], row["result"]
            require((row["repeat"], row["scenario"]) == (repeat, scenario), "scenario mismatch")
            require(row["features"] == [((repeat * 29 + feature * 17 + 1) % 256) / 256 for feature in range(12)],
                    "unpaired or unexpected input")
            before, after = (list(map(int, row[key])) for key in ("before", "after"))
            delta = [end - start for start, end in zip(before, after, strict=True)]
            cost = int(data["amount"]) if arm == "upfront" or scenario == "valid" else 0
            require(min(before + after) >= 0 and before[1] == 0 and delta == [-cost, 0, cost],
                    f"{arm}/{scenario}: principal mismatch")
            debits[arm, scenario].append(-delta[0])
            if arm == "upfront":
                expected = {"valid": "accepted", "mutated": "rejected", "unrelated": "rejected", "timeout": "SETTLED_INCOMPLETE"}
                require(result["status"] == expected[scenario] and result["signatures"] == 1 and
                        result["http"] == [402, 502 if scenario == "timeout" else 200], "upfront evidence mismatch")
                steps = [("settlementTx", "settlementGas")]
                if scenario != "timeout":
                    require(result["nativeValid"] is (scenario == "valid") and
                            result["onchainValid"] is (scenario != "mutated"), "wrong proof verdict")
                    steps += [("validationTx", "validationGas"), ("feedbackTx", "feedbackGas")]
                else:
                    require(not any(key in result for key in ("feedbackGas", "validationGas", "feedbackTx", "validationTx")),
                            "unexpected outage transactions")
            else:
                require(result["scenario"] == scenario and HASH.fullmatch(result["orderId"]) and
                        result["status"] == ("released" if scenario == "valid" else "refunded") and
                        result["balanceDelta"] == list(map(str, delta)), "escrow evidence mismatch")
                steps = [("approval", "approvalGas"), ("funding", "fundingGas"), ("resolution", "resolutionGas")]
                segment = result["verifierGas"]
                require(0 <= segment <= result["resolutionGas"] and
                        (segment > 0) == (scenario in ("valid", "mutated")), "unexpected escrow verification")
            if scenario == "valid":
                require(result["verifierGas"] > 100_000, "missing verifier gas")
            for tx, field in steps:
                require(HASH.fullmatch(result[tx]) and type(result[field]) is int and result[field] > 0, "invalid receipt")
                if tx != "approval":
                    require(result[tx] not in hashes, "reused transaction")
                    hashes.add(result[tx])
            gas[arm, scenario].append(sum(result[field] for _, field in steps))
    summary = {}
    for arm in ("upfront", "escrow"):
        losses = [value for name in SCENARIOS if name != "valid" for value in debits[arm, name]]
        summary[arm] = {
            "pairs": len(seen), "failedDeliveries": len(losses), "chargedFailures": sum(value > 0 for value in losses),
            "failureDebitMicro": sum(losses), "failureChargeRate": sum(value > 0 for value in losses) / len(losses),
            "medianGas": {name: median(gas[arm, name]) for name in SCENARIOS},
        }
    return summary


def cpu_trials(directory):
    rows = read_csv(directory / "zkml_paired_bench.csv")
    configs = reference_configs()
    expected = {(model, target, "cold", 0, SAMPLES[0]) for model, target in configs}
    expected.update((model, target, "warm", repeat, sample) for model, target in configs
                    for repeat in range(1, 11) for sample in SAMPLES)
    receipts = set()
    for row in rows:
        key = row["model"], row["target"]
        trial = *key, row["phase"], int(row["repeat"]), int(row["test_index"])
        require(row["device"] == "cpu" and trial in expected, "duplicate or unexpected CPU trial")
        expected.remove(trial)
        require(row["verify_tx"] not in receipts, "duplicate CPU receipt")
        receipts.add(row["verify_tx"])
        validate_paired_trial(row, directory, configs[key])
        require(all(row[field] == configs[key][field] for field in DIGESTS), "CPU bundle fingerprint mismatch")
    require(not expected, "incomplete CPU trial schedule")
    summary = paired_summary(rows)
    reconcile(load(directory / "zkml_paired_summary.json"), summary, "CPU repeat summary")
    return summary["configs"]


def report(directory):
    return {**controls(load(directory / "controls.json"), HERE / "results"),
            "economics": economics(load(directory / "economics.json")), "cpu": cpu_trials(directory)}


def run():
    repo = HERE.parent
    output = Path(os.environ.get("PHASE10_DIR", repo / ".cache/phase-10/latest")).resolve()
    require(not output.is_relative_to(HERE.resolve()), "rerun outside the published benchmark tree")
    env = dict(os.environ, PHASE10_DIR=str(output), ECONOMICS_REPEATS="10", VERIPAY_PROVER_DEVICE="cpu",
               RAYON_NUM_THREADS="4")
    for key in ("ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR", "VERIPAY_CUDA_TRACE_DIR"):
        env.pop(key, None)
    for task in (["bench:controls"], ["bench:economics"],
                 ["bench:zkml", "--paired-dir", str(output), "--bundle-dir", str(repo / ".cache/phase-10/bundles"),
                  "--devices", "cpu", "--repeats", "10"]):
        subprocess.run(["pnpm", "run", *task], env=env, cwd=repo, check=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--run", action="store_true")
    mode.add_argument("--build", type=Path)
    mode.add_argument("--compare", type=Path)
    args = parser.parse_args()
    if args.run:
        args.build = run()
    root = args.build or PUBLISHED
    result = report(root)
    require(result["economics"]["upfront"]["pairs"] == 40, "expected ten rounds of four pairs")
    if args.build:
        from plot_phase10 import plot
        plot(root, result)
        (root / "summary.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    else:
        reconcile(load(root / "summary.json"), result, "Phase 10")
    check_figures(root, FIGURES)
    if args.compare:
        require(load(args.compare / "controls.json") == load(root / "controls.json"), "offline control replay differs")
        independent = economics(load(args.compare / "economics.json"))
        for arm, observed in independent.items():
            require(observed["pairs"] == 40, "incomplete repeat run")
            for key in ("failureDebitMicro", "chargedFailures", "failureChargeRate"):
                require(observed[key] == result["economics"][arm][key], f"{arm}: independent {key} differs")
    print("Phase 10: 80 recorded pairs, 1000 controls, 40 live settlement pairs, 186 CPU proofs, 3 figures reconciled")
