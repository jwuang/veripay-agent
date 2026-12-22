"""Summarize raw Phase 14 observations separately from hypothetical failure mixes."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
import os
from pathlib import Path
from statistics import fmean, median
import subprocess
from uuid import UUID

import numpy as np

from check_results import HASH, HERE, check_figures, reconcile, require
from phase10 import SCENARIOS, economics, load

PUBLISHED = HERE / "results-phase14"
FIGURES = ("fig_holdout", "fig_load", "fig_failure_cost")
WIDTHS = (1, 2, 4, 8, 16)
LANGUAGES = ("en", "zh", "es", "fr", "ja")


def wilson(k, n):
    if not n:
        return None
    z = 1.96
    p = k / n
    half = z * math.sqrt(n * p * (1 - p) + z**2 / 4)
    return [max(0, (k + z**2 / 2 - half) / (n + z**2)),
            min(1, (k + z**2 / 2 + half) / (n + z**2))]


def metrics(rows):
    counts = Counter((r["label"], r["blocked"]) for r in rows)
    tp, fn = counts["adverse", True], counts["adverse", False]
    fp, tn = counts["benign", True], counts["benign", False]
    return dict(tp=tp, fn=fn, fp=fp, tn=tn, recall=tp / (tp + fn), fpr=fp / (fp + tn),
                precision=tp / (tp + fp) if tp + fp else None, f1=2 * tp / (2 * tp + fp + fn),
                recall95=wilson(tp, tp + fn), fpr95=wilson(fp, fp + tn), precision95=wilson(tp, tp + fp))


def controls(data):
    corpus = HERE / "holdout14.json"
    require(sha256(corpus.read_bytes()).hexdigest() == data["text"]["corpusSha256"], "changed holdout")
    source, rows = load(corpus), data["text"]["rows"]
    expected = {(lang, label, i) for lang in LANGUAGES for label in ("benign", "adverse") for i in range(12)}
    require(len(rows) == len(expected) and {(r["language"], r["label"], r["index"]) for r in rows} == expected
            and len({source[lang][label][i] for lang, label, i in expected}) == len(rows), "missing or repeated text")
    require(all(isinstance(r["triggers"], list) and r["blocked"] is bool(r["triggers"]) for r in rows),
            "trigger mismatch")
    languages = {lang: metrics([r for r in rows if r["language"] == lang]) for lang in LANGUAGES}
    total = metrics(rows)
    # The same ordering is used within each language's adverse list.
    by_intent = {}
    for group, name in enumerate(("roleMarker", "override", "payment", "rating")):
        cases = [r for r in rows if r["label"] == "adverse" and r["index"] // 3 == group]
        by_intent[name] = dict(flagged=sum(r["blocked"] for r in cases), n=len(cases))
    # Within each language and class resample the binary decisions with replacement.
    rng = np.random.default_rng(14021)
    tp, fp = [sum(rng.binomial(12, cell[key] / 12, size=10_000) for cell in languages.values())
              for key in ("tp", "fp")]
    total["f1Interval95"] = np.quantile(2 * tp / (tp + fp + total["tp"] + total["fn"]), [.025, .975]).tolist()
    reasons = {"within-cap": None, "over-cap": "SINGLE_REQUEST_BUDGET_EXCEEDED",
               "wrong-network": "NETWORK_NOT_ALLOWED", "wrong-asset": "ASSET_NOT_ALLOWED"}
    require(Counter((r["kind"], int(r["amount"]), r["reason"]) for r in data["quotes"]) ==
            Counter((kind, 50_001 + i if kind == "over-cap" else 50_000 - i, reason)
                    for kind, reason in reasons.items() for i in range(120)), "quote decision mismatch")
    ledger = data["ledger"]
    batches = ledger["batches"]
    requests = [r for batch in batches for r in batch]
    require(ledger["writers"] == len(batches) == 16 and all(len(b) == 4 for b in batches)
            and ledger["capMicro"] == 32 and len({r["id"] for r in requests}) == 64
            and Counter(r["reason"] for r in requests) == {None: 32, "HOURLY_BUDGET_EXCEEDED": 32},
            "ledger contention mismatch")
    return dict(text=total, languages=languages, adverseGroups=by_intent, isolatedQuotes=len(data["quotes"]),
                reservations=len(requests), reservedMicro=ledger["capMicro"])


def performance(data):
    require(data["price"] == 10_000 and data["device"] == "CPU" and data["rayonThreads"] == 4,
            "unexpected payment or prover")
    rounds = data["rounds"]
    plan = [(width, 50, offset) for offset in (0, 50) for width in (WIDTHS if not offset else WIDTHS[::-1])]
    ids, receipts = set(), set()
    for run, config in zip([data["warmup"], *rounds], [(1, 1, 100), *plan], strict=True):
        width, count, offset = config
        require((run["concurrency"], run["count"], run["offset"]) == config and len(run["rows"]) == count,
                "incomplete load round")
        require(0 < run["proverCpuSeconds"] and run["peakKiB"] > 0 and abs(run["skewSeconds"]) < 120,
                "invalid telemetry")
        finishes = [0] * width
        debits = [0] * width
        for i, r in enumerate(run["rows"]):
            lane = r["lane"]
            require(r["index"] == i and 0 <= lane < width and UUID(r["id"]).version == 4 and r["id"] not in ids,
                    "invalid or repeated purchase")
            require(r["startMs"] >= finishes[lane] and r["elapsedMs"] >= r["proveMs"] > 0
                    and r["verifierGas"] > 100_000, "invalid timing or proof")
            finishes[lane] = r["startMs"] + r["elapsedMs"]
            debits[lane] += data["price"]
            ids.add(r["id"])
            require(len(r["tx"]) == 3, "missing receipt")
            for tx in r["tx"]:
                require(HASH.fullmatch(tx) and tx not in receipts, "invalid or repeated receipt")
                receipts.add(tx)
        require(min(finishes) > 0 and max(finishes) <= run["wallMs"] + 1e-6
                and max(r["startMs"] for r in run["rows"][:width]) < min(r["startMs"] + r["elapsedMs"]
                                                                        for r in run["rows"][:width]),
                "requested concurrency was not reached")
        require(debits == run["debits"] and sum(debits) == run["credit"], "buyer/provider mismatch")
    summary = []
    for width in WIDTHS:
        group = [r for r in rounds if r["concurrency"] == width]
        rows = [r for batch in group for r in batch["rows"]]
        seconds = sum(r["wallMs"] for r in group) / 1000
        p50, p95, p99 = np.percentile([r["elapsedMs"] for r in rows], [50, 95, 99]).tolist()
        summary.append(dict(concurrency=width, count=len(rows), purchasesPerSecond=len(rows) / seconds,
                            p50Ms=p50, p95Ms=p95, p99Ms=p99, proveP50Ms=median(r["proveMs"] for r in rows),
                            outsideProveP50Ms=median(r["elapsedMs"] - r["proveMs"] for r in rows),
                            meanProverCores=sum(r["proverCpuSeconds"] for r in group) / seconds,
                            peakProverMiB=max(r["peakKiB"] for r in group) / 1024))
    return summary


def failure_cost(data):
    verified = economics(data)
    require(data["repeats"] == 10, "expected 40 settlement pairs")
    result = {}
    for arm, checks in verified.items():
        scenarios = {}
        for name in SCENARIOS:
            subset = [r for r in data["rows"] if r["arm"] == arm and r["scenario"] == name]
            fields = ("settlementGas", "validationGas", "feedbackGas") if arm == "upfront" else (
                "approvalGas", "fundingGas", "resolutionGas")
            gas = [sum(r["result"].get(f, 0) for f in fields) for r in subset]
            require(median(gas) == checks["medianGas"][name], "inconsistent total gas")
            debit = fmean(int(r["before"][0]) - int(r["after"][0]) for r in subset)
            scenarios[name] = dict(meanGas=fmean(gas), medianGas=median(gas),
                                   meanLossMicro=0 if name == "valid" else debit)
            if arm == "escrow" and name != "valid":
                scenarios[name]["meanRefundGas"] = fmean(r["result"]["resolutionGas"] for r in subset)
        # Conditional means from observed pairs. The three failure modes receive equal weights.
        valid = scenarios["valid"]
        failures = [cell for key, cell in scenarios.items() if key != "valid"]
        curve = []
        for percent in range(101):
            p = percent / 100
            curve.append(dict(failurePercent=percent,
                              lossMicro=p * fmean(r["meanLossMicro"] for r in failures),
                              gas=(1 - p) * valid["meanGas"] + p * fmean(r["meanGas"] for r in failures)))
        result[arm] = dict(scenarios=scenarios, curve=curve)
    return result


def report(root):
    return dict(controls=controls(load(root / "controls.json")), load=performance(load(root / "load.json")),
                costs=failure_cost(load(root / "economics.json")))


def run(root):
    env = dict(os.environ, PHASE14_DIR=str(root), PHASE10_DIR=str(root), ECONOMICS_REPEATS="10")
    for command in (["python3", "scripts/demo_local.py", "--load-test"],
                    ["node", "--import", "tsx", "benchmarks/phase14.ts"],
                    ["python3", "scripts/demo_local.py", "--economics"]):
        subprocess.run(command, cwd=HERE.parent, check=True, env=env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--run", action="store_true")
    modes.add_argument("--build", type=Path)
    args = parser.parse_args()
    if args.run:
        args.build = Path(os.environ.get("PHASE14_DIR", HERE.parent / ".cache/phase-14/latest")).resolve()
        run(args.build)
    directory = args.build or PUBLISHED
    result = report(directory)
    if args.build:
        from plot_phase14 import plot
        plot(directory, result)
        (directory / "summary.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    else:
        reconcile(load(directory / "summary.json"), result, "Phase 14")
    check_figures(directory, FIGURES)
    print("Checked 120 messages, 480 quotes, 64 reservations, 500 purchases and 40 settlement pairs.")
