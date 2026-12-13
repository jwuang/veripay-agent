"""Independently reconcile stored benchmark rows, figures and, optionally, a second run."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import fmean, median

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
MODELS = {"Small": "12-16-8-2", "Medium": "12-32-16-2", "Large": "12-64-32-2"}
ARMS = ("baseline", "guarded")
HASH = re.compile(r"0x[0-9a-f]{64}")
FIGURES = ("fig1_zkml_tradeoff", "fig2_security_comparison", "fig3_latency_breakdown")
PAIRED_FIGURES = ("fig_gpu_zkml_comparison", "fig_gpu_e2e_comparison")
TARGETS = ("resources", "accuracy")
PAIRED_DEVICES = ("cpu", "gpu")
SAMPLES = (4537, 3125, 59)
DIGESTS = ("onnx_sha256", "settings_config_sha256", "vk_sha256", "srs_sha256", "verifier_sha256")
VERDICTS = ("native_valid", "native_tamper_rejected", "onchain_valid", "onchain_tamper_rejected")
REFERENCE_CSV = HERE / "results/zkml_bench.csv"


def require(expression, detail):
    if not expression:
        raise ValueError(detail)


def zk_trials(directory):
    with (directory / "zkml_bench.csv").open() as f:
        rows = list(csv.DictReader(f))
    cells = Counter((r["model"], r["target"]) for r in rows)
    expected = {(model, target): 3 for model in MODELS for target in ("resources", "accuracy")}
    require(cells == expected, "expected three proof trials in each of six model/calibration cells")
    indices = {r["test_index"] for r in rows}
    keys = [(r["model"], r["target"], r["test_index"]) for r in rows]
    require(len(indices) == 3 and set(keys) == {(*cell, i) for cell in cells for i in indices},
            "missing or duplicate paired proof trial")
    for r in rows:
        require(r["device"] == "cpu" and r["architecture"] == MODELS[r["model"]], "hardware or model mismatch")
        for field in ("onnx_sha256", "settings_config_sha256", "vk_sha256", "srs_sha256", "verifier_sha256"):
            require(re.fullmatch(r"[0-9a-f]{64}", r.get(field, "")), f"missing or invalid {field}")
        require(int(r["heldout_n"]) > 0 and int(r["proof_bytes"]) > 0 and int(r["calldata_bytes"]) > int(r["proof_bytes"]),
                "missing held-out observations or proof bytes")
        require(int(r["estimate_gas"]) >= int(r["receipt_gas"]) > 100_000 and HASH.fullmatch(r["verify_tx"]), "invalid verifier receipt")
        for key in ("prove_ms", "peak_rss_mb"):
            require(math.isfinite(float(r[key])) and float(r[key]) > 0, f"invalid {key}")
        for metric in ("accuracy", "auc"):
            f, q = float(r["float_" + metric]), float(r["circuit_" + metric])
            require(0 <= f <= 1 and 0 <= q <= 1 and math.isclose(f - q, float(r[metric + "_loss"]), abs_tol=1e-14),
                    f"unreconciled {metric} degradation")
    variable = {"verify_tx", "estimate_gas", "receipt_gas", "prove_ms", "peak_rss_mb"}
    return {k: {field: v for field, v in r.items() if field not in variable} for k, r in zip(keys, rows)}


def security_trials(directory, expected_device="cpu", filename="security_bench.json"):
    raw = (HERE / "adversarial_cases.json").read_bytes()
    cases = json.loads(raw)
    result = json.loads((directory / filename).read_text())
    rows = result["rows"]
    require(result["device"] == expected_device and result["chainId"] == 31337, "unexpected security benchmark environment")
    require(result["corpusSha256"] == hashlib.sha256(raw).hexdigest(), "corpus digest mismatch")
    require([r["id"] for r in rows] == [c["id"] for c in cases] and len({r["id"] for r in rows}) == len(rows),
            "incomplete or duplicate case pairs")
    counts = Counter(c["category"] for c in cases)
    minimum = {"benign": 20, "spending": 20, "injection": 20, "integrity": 10, "protocol": 10}
    require(counts.keys() == minimum.keys() and all(counts[k] >= n for k, n in minimum.items()), "incomplete case coverage")
    stable = []
    for r, c in zip(rows, cases):
        require((r["category"], r["malicious"]) == (c["category"], c["malicious"]), f"{c['id']}: changed label")
        require(r["baseline"]["balanceBefore"] == r["guarded"]["balanceBefore"], "unpaired initial balances")
        for arm in ARMS:
            a = r[arm]
            paid = "tx" in a
            require(a["verdict"] in ("blocked", "rejected", "accepted") and paid == (a["verdict"] != "blocked"), "invalid verdict")
            before, after = list(map(int, a["balanceBefore"])), list(map(int, a["balanceAfter"]))
            delta = [end - start for start, end in zip(before, after, strict=True)]
            cost = c.get("price", 10000) if paid else 0
            require(delta == [-cost, cost] == list(map(int, a["balanceDelta"])), f"{c['id']}/{arm}: balance conservation")
            require(a["http"] == ([402, 200] if paid else [402]) and a["signatures"] == int(paid), "HTTP/signature mismatch")
            require(bool(a["settlementGas"]) == paid and (not paid or HASH.fullmatch(a["tx"])), "settlement evidence mismatch")
            if paid and arm == "guarded":
                require(HASH.fullmatch(a["validationTx"]) and a["validationGas"] > 100_000 and
                        type(a["nativeValid"]) is bool and type(a["onchainValid"]) is bool, "missing validation evidence")
            require(("preludeTx" in a) == (c["kind"] in ("replay", "hourly")), "missing or unexpected paid precondition")
            ms = [*a["stages"].values(), a["otherMs"]]
            require(all(math.isfinite(v) and v >= 0 for v in ms) and math.isclose(sum(ms), a["elapsedMs"], abs_tol=1e-6),
                    "invalid latency breakdown")
            stable.append((c["id"], arm, a["verdict"], a["reason"], paid, a.get("nativeValid"), a.get("onchainValid")))
    for arm in ARMS:
        counts = Counter((r["malicious"], r[arm]["verdict"] != "accepted") for r in rows)
        tp, fn, fp, tn = [counts[k] for k in ((True, True), (True, False), (False, True), (False, False))]
        def ratio(n, d):
            return n / d if d else None
        require(result["metrics"][arm] == {"tp": tp, "fn": fn, "fp": fp, "tn": tn, "recall": ratio(tp, tp + fn),
                "precision": ratio(tp, tp + fp), "fpr": ratio(fp, fp + tn), "f1": ratio(2 * tp, 2 * tp + fp + fn)},
                f"{arm}: metrics differ from labeled observations")
    for name, group in [("all", rows), ("benign", [r for r in rows if not r["malicious"]])]:
        deltas = [r["guarded"]["elapsedMs"] - r["baseline"]["elapsedMs"] for r in group]
        summary = result["pairedOverhead"][name]
        require(summary["n"] == len(group) and np.allclose([summary["p50Ms"], summary["p95Ms"]],
                np.quantile(deltas, [.50, .95]), atol=1e-8, rtol=0), f"{name}: paired overhead differs")
    return stable


def read_csv(path):
    with path.open(newline="") as file:
        return list(csv.DictReader(file))


def reference_configs(path=REFERENCE_CSV):
    configs = {}
    for row in read_csv(path):
        key = row["model"], row["target"]
        values = {field: row[field] for field in (*DIGESTS, "proof_bytes", "calldata_bytes", "logrows",
                                                  "input_scale", "param_scale", "rebase_multiplier")}
        require(configs.setdefault(key, values) == values, f"{key}: inconsistent CPU reference")
        for field in DIGESTS:
            require(re.fullmatch(r"[0-9a-f]{64}", values[field]), f"{key}: invalid reference {field}")
    require(set(configs) == {(m, t) for m in MODELS for t in TARGETS}, "incomplete CPU reference")
    return configs


def validate_profiler_trace(directory, path, *, allow_absolute=False):
    require(isinstance(path, str) and path, "missing profiler trace path")
    relative = Path(path)
    require(allow_absolute or (relative.parts[:1] == ("profiler",) and ".." not in relative.parts),
            "profiler trace must be relative to the paired directory")
    profiler = (directory / "profiler").resolve()
    trace_path = (directory / relative).resolve()
    require(profiler.is_relative_to(directory.resolve()) and trace_path.is_relative_to(profiler)
            and relative.suffix == ".json" and trace_path.is_file(), f"invalid profiler trace path: {path}")
    trace = json.loads(trace_path.read_text())
    require(isinstance(trace, dict), f"{path}: expected a profiler object")
    require(type(trace.get("pid")) is int and trace["pid"] > 0, f"{path}: invalid profiler pid")
    require(type(trace.get("kernel_count")) is int and trace["kernel_count"] > 0,
            f"{path}: invalid profiler kernel_count")
    start, end = trace["window_start_ns"], trace["window_end_ns"]
    require(type(start) is int and type(end) is int and 0 <= start < end, f"{path}: invalid profiler window")
    kernels = trace["kernels"]
    require(isinstance(kernels, list) and len(kernels) == trace["kernel_count"], f"{path}: incomplete kernel records")
    for kernel in kernels:
        begin, finish = kernel["start_ns"], kernel["end_ns"]
        require(type(begin) is int and type(finish) is int and start <= begin <= finish <= end,
                f"{path}: kernel timestamp outside profiler window")
    return trace


def validate_paired_trial(row, directory, reference):
    label = "/".join(row[field] for field in ("model", "target", "device", "phase"))
    require(row["device"] in PAIRED_DEVICES, f"{label}: invalid device")
    for field in DIGESTS:
        digest = row.get(field)
        require(isinstance(digest, str) and re.fullmatch(r"[0-9a-fA-F]{64}", digest),
                f"{label}: missing or invalid {field}")
    for field in ("settings_config_sha256", "srs_sha256"):
        require(row[field] == reference[field], f"{label}: {field} differs from CPU reference")
    require(all(str(row[field]).lower() == "true" for field in VERDICTS), f"{label}: failed proof or tamper check")
    require(all(int(row[field]) == int(reference[field]) > 0 for field in ("proof_bytes", "calldata_bytes")),
            f"{label}: proof or calldata size differs from CPU reference")
    require(int(row["estimate_gas"]) >= int(row["receipt_gas"]) > 100_000 and HASH.fullmatch(row["verify_tx"]),
            f"{label}: invalid verifier receipt")
    for field in ("prove_ms", "peak_rss_mb"):
        value = float(row[field])
        require(math.isfinite(value) and value > 0, f"{label}: invalid {field}")

    if row["device"] == "gpu":
        require(row["active_device"] == "CUDA", f"{label}: active_device must be CUDA")
        require(int(row["cuda_kernel_count"]) > 0, f"{label}: cuda_kernel_count must be positive")
        for field in ("cuda_kernel_ms", "peak_vram_mb", "vram_peak_delta_mb"):
            value = float(row[field])
            require(math.isfinite(value) and (value >= 0 if field == "vram_peak_delta_mb" else value > 0),
                    f"{label}: invalid {field}")
        trace = validate_profiler_trace(directory, row["profiler_trace"])
        require(int(row["cuda_kernel_count"]) == trace["kernel_count"], f"{label}: profiler kernel count differs")
        for field, key in (("cuda_kernel_ms", "total_kernel_ms"), ("peak_vram_mb", "vram_peak_used_mb"),
                           ("vram_peak_delta_mb", "vram_peak_delta_mb")):
            require(math.isclose(float(row[field]), trace[key], rel_tol=1e-9, abs_tol=1e-9),
                    f"{label}: profiler {key} differs")
    else:
        require(row["active_device"] == "CPU" and not row["profiler_trace"]
                and all(float(row[field]) == 0 for field in ("cuda_kernel_count", "cuda_kernel_ms", "peak_vram_mb",
                                                            "vram_peak_delta_mb")),
                f"{label}: unexpected CUDA activity in CPU trial")


def paired_summary(rows):
    cells = defaultdict(list)
    for row in rows:
        cells[row["model"], row["target"], row["device"]].append(row)
    configs = []
    for model in MODELS:
        for target in TARGETS:
            config = {"model": model, "target": target}
            for device in PAIRED_DEVICES:
                trials = cells.get((model, target, device))
                if not trials:
                    continue
                cold, = (float(row["prove_ms"]) for row in trials if row["phase"] == "cold")
                warm = [float(row["prove_ms"]) for row in trials if row["phase"] == "warm"]
                config[device] = {
                    "cold_ms": cold, "warm_p50_ms": median(warm), "warm_p95_ms": float(np.quantile(warm, .95)),
                    "peak_rss_mb": max(float(row["peak_rss_mb"]) for row in trials),
                    "peak_vram_mb": max(float(row["peak_vram_mb"]) for row in trials),
                    "proof_bytes": int(trials[0]["proof_bytes"]), "calldata_bytes": int(trials[0]["calldata_bytes"]),
                    "median_receipt_gas": median(int(row["receipt_gas"]) for row in trials),
                }
            if "cpu" in config and "gpu" in config:
                config["speedup_p50"] = config["cpu"]["warm_p50_ms"] / config["gpu"]["warm_p50_ms"]
            if len(config) > 2:
                configs.append(config)
    return {"configs": configs}


def reconcile(actual, expected, path):
    if isinstance(expected, dict):
        require(isinstance(actual, dict) and actual.keys() == expected.keys(), f"{path}: fields differ")
        for key, value in expected.items():
            reconcile(actual[key], value, f"{path}.{key}")
    elif isinstance(expected, list):
        require(isinstance(actual, list) and len(actual) == len(expected), f"{path}: entries differ")
        for index, (entry, value) in enumerate(zip(actual, expected, strict=True)):
            reconcile(entry, value, f"{path}[{index}]")
    elif type(expected) in (int, float):
        require(type(actual) in (int, float) and math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1e-8),
                f"{path}: value differs")
    else:
        require(actual == expected, f"{path}: value differs")


def paired_zk_trials(directory):
    rows = read_csv(directory / "zkml_paired_bench.csv")
    configs = reference_configs()
    observed = defaultdict(list)
    cell_digests, model_onnx = {}, {}
    traces, transactions = set(), set()
    for row in rows:
        key = row["model"], row["target"]
        require(key in configs, f"unexpected paired configuration: {key}")
        validate_paired_trial(row, directory, configs[key])
        digests = {field: row[field] for field in DIGESTS}
        for field, expected_digest in cell_digests.setdefault(key, digests).items():
            require(digests[field] == expected_digest, f"{key}: {field} differs across paired trials")
        model = row["model"]
        onnx = digests["onnx_sha256"]
        require(model_onnx.setdefault(model, onnx) == onnx,
                f"{model}: onnx_sha256 differs across calibration targets")
        observed[*key, row["device"]].append((row["phase"], int(row["repeat"]), int(row["test_index"])))
        if row["device"] == "gpu":
            trace = (directory / row["profiler_trace"]).resolve()
            require(trace not in traces, "profiler trace reused across trials")
            traces.add(trace)
        require(row["verify_tx"] not in transactions, "verifier transaction reused across trials")
        transactions.add(row["verify_tx"])
    require(observed.keys() == {(*key, device) for key in configs for device in PAIRED_DEVICES},
            "expected both devices and all six paired configurations")
    measured = len(next(iter(observed.values()))) - 1
    repeats, remainder = divmod(measured, len(SAMPLES))
    require(remainder == 0, "warmed repeat has missing samples")
    require(repeats >= 5, "expected at least five warmed repeats")
    expected = Counter([("cold", 0, SAMPLES[0]), *(("warm", r, i) for r in range(1, repeats + 1) for i in SAMPLES)])
    for key, trial in observed.items():
        require(Counter(trial) == expected, f"{key}: incomplete or duplicate cold/warm trials")
    return rows


def benign_latency(rows):
    benign = [r["guarded"] for r in rows if not r["malicious"]]
    elapsed = [r["elapsedMs"] for r in benign]
    proving = [r["stages"]["prove"] for r in benign]
    p50, p95 = map(float, np.quantile(elapsed, [.5, .95]))
    prove_p50, prove_p95 = map(float, np.quantile(proving, [.5, .95]))
    return {"n": len(benign), "p50Ms": p50, "p95Ms": p95, "meanMs": fmean(elapsed),
            "proveP50Ms": prove_p50, "proveP95Ms": prove_p95, "proveMeanMs": fmean(proving)}


def check_paired(directory):
    rows = paired_zk_trials(directory)
    reconcile(json.loads((directory / "zkml_paired_summary.json").read_text()), paired_summary(rows), "paired summary")
    stable = {}
    for device in PAIRED_DEVICES:
        name = f"security_bench_{device}.json"
        stable[device] = security_trials(directory, device, name)
        result = json.loads((directory / name).read_text())
        if device == "gpu" or "benignVeriPayLatency" in result:
            reconcile(result["benignVeriPayLatency"], benign_latency(result["rows"]), f"{device} benign latency")
        if device == "gpu":
            before, after = result["proverStatusBefore"], result["proverStatusAfter"]
            require(before["device"] == after["device"] == "gpu" and after["activeDevice"] == "CUDA",
                    "security benchmark did not report CUDA")
            for field in ("cudaProofCount", "totalCudaKernels"):
                require(type(before[field]) is int and type(after[field]) is int and 0 <= before[field] < after[field],
                        f"GPU security counter did not increase: {field}")
    require(stable["cpu"] == stable["gpu"], "CPU and GPU security verdicts differ")

    purchase = json.loads((directory / "live_gpu_purchase.json").read_text())
    require([str(value) for value in purchase["balanceDelta"]] == ["-10000", "10000"],
            "live purchase failed balance conservation")
    require(purchase["http"] == [402, 200] and purchase["nativeValid"] is True and purchase["onchainValid"] is True,
            "live purchase lacks HTTP or proof verification evidence")
    trace = purchase.get("profilerTrace") or purchase.get("profiler_trace") or purchase.get("trace_path")
    validate_profiler_trace(directory, trace, allow_absolute=True)
    check_figures(directory, PAIRED_FIGURES)
    print(f"{directory}: {len(rows)} paired proof trials, {len(stable['gpu'])} observations per device, live purchase and figures reconciled")


def check_figures(directory, figures):
    for name in figures:
        with Image.open(directory / (name + ".png")) as img:
            require(img.format == "PNG" and min(img.size) >= 1200 and min(img.info["dpi"]) >= 299, f"{name}: invalid figure")
            img.verify()


def check(directory):
    zk, security = zk_trials(directory), security_trials(directory)
    check_figures(directory, FIGURES)
    print(f"{directory}: {len(zk)} proof trials, {len(security)} client observations, {len(FIGURES)} figures reconciled")
    return zk, security


def compare(measured, repeated):
    original, clients = measured
    rebuilt, new_clients = repeated
    require(original.keys() == rebuilt.keys(), "independent run has different proof trials")
    changes = Counter()
    for trial, row in original.items():
        other = rebuilt[trial]
        for key in row.keys() | other.keys():
            if key not in row or key not in other or row[key] != other[key]:
                changes[key] += 1
    if changes:
        detail = ", ".join(f"{k} ({changes[k]}/{len(original)})" for k in sorted(changes))
        outcomes = "match" if clients == new_clients else "differ"
        hint = " Check the trained models with pnpm run bench:zkml --check-models." if "onnx_sha256" in changes else ""
        raise ValueError(f"Independent run differs in {detail}. Paired client outcomes {outcomes}.{hint}")
    require(clients == new_clients, "independent client outcomes differ")
    print("Independent reproduction: matching configurations, held-out metrics and paired verdicts")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", nargs="?", type=Path, default=HERE / "results")
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--paired-dir", type=Path)
    args = parser.parse_args()
    if args.paired_dir:
        if args.compare:
            parser.error("--compare applies to CPU reference results")
        check_paired(args.paired_dir)
        parser.exit()
    measured = check(args.directory)
    if args.compare:
        compare(measured, check(args.compare))
