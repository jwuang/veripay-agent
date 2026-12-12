"""Independently reconcile stored benchmark rows, figures and, optionally, a second run."""
import argparse
from collections import Counter
import csv
import hashlib
import json
import math
from pathlib import Path
import re

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
MODELS = {"Small": "12-16-8-2", "Medium": "12-32-16-2", "Large": "12-64-32-2"}
ARMS = ("baseline", "guarded")
HASH = re.compile(r"0x[0-9a-f]{64}")
FIGURES = ("fig1_zkml_tradeoff", "fig2_security_comparison", "fig3_latency_breakdown")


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


def security_trials(directory):
    raw = (HERE / "adversarial_cases.json").read_bytes()
    cases = json.loads(raw)
    result = json.loads((directory / "security_bench.json").read_text())
    rows = result["rows"]
    require(result["device"] == "cpu" and result["chainId"] == 31337, "unexpected security benchmark environment")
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


def check(directory):
    zk, security = zk_trials(directory), security_trials(directory)
    for name in FIGURES:
        with Image.open(directory / (name + ".png")) as img:
            require(img.format == "PNG" and min(img.size) >= 1200 and min(img.info["dpi"]) >= 299, f"{name}: invalid figure")
            img.verify()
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
    args = parser.parse_args()
    measured = check(args.directory)
    if args.compare:
        compare(measured, check(args.compare))
