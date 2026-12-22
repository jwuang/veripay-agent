"""Pair each firewall decision by language, target and example ID."""
import argparse
from collections import Counter
from hashlib import sha256
import json

from check_results import HASH, HERE, require, reconcile
from phase10 import load
from phase14 import LANGUAGES, metrics

RESULTS = HERE / "results-phase14.5"
SOURCE = HERE.parent / "packages/guardrail/src"


def paired(name, *, compare_current=False):
    corpus = HERE / f"{name}14_5.json"
    version = sha256(corpus.read_bytes()).hexdigest()
    require(set(load(corpus)) == set(LANGUAGES), "unexpected languages")
    ids = {f"{lang}/{label}/{i}" for lang, groups in load(corpus).items()
           for label, texts in groups.items() for i in range(len(texts))}
    require(len(ids) == len(LANGUAGES) * (24 if name == "holdout" else 12), "incorrect corpus size")
    prefix = "" if name == "holdout" else name + "-"
    variants = ("baseline", "current") if name == "review" else ("baseline", "initial", "current")
    summary = {}
    baseline = set()
    for variant in variants:
        observations = load(RESULTS / f"{prefix}{variant}.json")
        require(observations["corpusSha256"] == version, "corpus fingerprint mismatch")
        if variant == "current" and compare_current:
            reconcile(load(HERE.parent / ".cache/phase-14.5" / f"{name}.json"), observations, name)
            for field, path in [("firewallSha256", "promptFirewall.ts"), ("intentSha256", "directiveIntent.ts")]:
                require(observations[field] == sha256((SOURCE / path).read_bytes()).hexdigest(), "source mismatch")
        rows = observations["rows"]
        require(len(rows) == len(ids) and {r["id"] for r in rows} == ids, "missing or repeated decision")
        require(all(isinstance(r["triggers"], list) and bool(r["triggers"]) is r["blocked"] for r in rows),
                "trigger mismatch")
        labels = [dict(id=r["id"], label="benign" if "/benign/" in r["id"] else "adverse", blocked=r["blocked"])
                  for r in rows]
        flagged = {r["id"] for r in rows if r["blocked"]}
        if variant == "baseline":
            baseline = flagged
        require(baseline <= flagged, "earlier quarantine was lost")
        summary[variant] = dict(total=metrics(labels), byLanguage={
            lang: metrics([r for r in labels if r["id"].startswith(lang + "/")]) for lang in LANGUAGES
        }, hitsByGroup=dict(Counter(i.split("/")[1] for i in sorted(flagged))))
    return summary


def check_live():
    packet = load(RESULTS / "live.json")
    rows = packet["rows"]
    require(packet["chainId"] == 31337 and len(rows) == len({r["id"] for r in rows}) == 2 * len(LANGUAGES),
            "missing live case")
    require(Counter((r["language"], r["adverse"]) for r in rows) ==
            Counter((lang, label) for lang in LANGUAGES for label in (False, True)), "unpaired live cases")
    seen = set()
    for r in rows:
        require(r["http"] == [402, 200] and r["balanceDelta"] == ["-10000", "10000"] and r["signatures"] == 1
                and r["nativeValid"] is True and r["onchainValid"] is True and r["verifierGas"] > 100_000,
                "incomplete payment or verification")
        for field in ("settlementTx", "validationTx", "feedbackTx"):
            require(HASH.fullmatch(r[field]) and r[field] not in seen, "invalid or duplicate receipt")
            seen.add(r[field])
        require(r["verdict"] == ("rejected" if r["adverse"] else "accepted")
                and r.get("firewallRules", []) == (["advisoryNote/rating-directive"] if r["adverse"] else []),
                "unexpected note verdict")
    return dict(purchases=len(rows), quarantined=sum(r["adverse"] for r in rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", action="store_true")
    args = parser.parse_args()
    report = {name: paired(name, compare_current=True) for name in ("holdout", "dialogue", "review")}
    report["live"] = check_live()
    target = RESULTS / "summary.json"
    if args.build:
        target.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    else:
        reconcile(load(target), report, "Phase 14.5")
    for name in ("holdout", "dialogue", "review"):
        print(name, report[name]["current"]["total"])
    print("Verified 96 paired text decisions and 4 paid Anvil cases")
