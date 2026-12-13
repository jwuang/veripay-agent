"""Publication figures from proof trials and paired client observations."""
import argparse
from collections import defaultdict
import csv
import json
import os
from pathlib import Path
from statistics import mean, median
from tempfile import TemporaryDirectory

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
from matplotlib.ticker import PercentFormatter
from check_results import PAIRED_FIGURES, REFERENCE_CSV, benign_latency, paired_summary, read_csv, reconcile

RESULTS = Path(os.environ.get("BENCH_RESULTS_DIR", Path(__file__).resolve().parent / "results"))
INK, MUTED, TEAL, BLUE = "#162B38", "#485C69", "#106E60", "#3E619F"
plt.rcParams.update({"font.size": 9, "text.color": INK, "axes.labelcolor": INK, "xtick.color": MUTED,
                     "ytick.color": MUTED, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.spines.left": False, "axes.edgecolor": "#BBC9D0", "axes.axisbelow": True,
                     "legend.frameon": False, "savefig.facecolor": "white"})


def heading(fig, title, subtitle):
    fig.text(0.08, 0.94, title, ha="left", va="top", fontsize=16, weight="bold")
    fig.text(0.08, 0.855, subtitle, ha="left", va="top", fontsize=9, color=MUTED)


def tradeoff(trials):
    device = trials[0]["device"]
    cells = defaultdict(list)
    for row in trials:
        cells[row["model"], row["target"]].append(row)
    fig, axes = plt.subplots(1, 2, figsize=(10, 4.6))
    fig.subplots_adjust(left=0.08, right=0.97, top=0.72, bottom=0.21, wspace=0.32)
    heading(fig, "Proving time and EVM verification cost",
            "Three held-out wallets per cell. Markers show medians. Vertical lines span the observed range.")
    models = ["Small", "Medium", "Large"]
    for ax, field, unit in zip(axes, ["prove_ms", "receipt_gas"],
                               [f"{device.upper()} proving time (s)", "Verifier transaction (thousand gas)"]):
        for pos, name in enumerate(models):
            for offset, target, color in [(-0.12, "resources", TEAL), (0.12, "accuracy", BLUE)]:
                values = [float(r[field]) / 1000 for r in cells[name, target]]
                center = median(values)
                ax.errorbar(pos + offset, center, yerr=[[center - min(values)], [max(values) - center]],
                            color=color, marker="o" if target == "resources" else "D", ms=6, capsize=3, lw=1.7)
        ax.set(xticks=range(3), xticklabels=models, xlim=(-0.43, 2.43), ylabel=unit)
        ax.set_ylim(0, 1.12 * max(float(row[field]) for row in trials) / 1000)
        ax.grid(axis="y", color="#DFE7E9")
    fig.legend([Line2D([], [], color=TEAL, marker="o", ls=""), Line2D([], [], color=BLUE, marker="D", ls="")],
               ["Resources calibration", "Accuracy calibration"], loc="lower center", ncol=2)
    return fig


def comparison(rows):
    groups = [("spending", "Budget / payee"), ("injection", "Response text"), ("integrity", "Model / proof"),
              ("protocol", "Replay / network / asset")]
    fig, ax = plt.subplots(figsize=(9.0, 4.7))
    fig.subplots_adjust(left=0.29, right=0.90, top=0.71, bottom=0.22)
    heading(fig, "Attack block rate by category",
            "A block includes refusal before signing or rejection of a paid response. Labels show blocked / attempted.")
    for arm, offset, color in [("baseline", -0.19, BLUE), ("guarded", 0.19, TEAL)]:
        for i, (category, _) in enumerate(groups):
            subset = [r for r in rows if r["category"] == category and r["malicious"]]
            count = sum(r[arm]["verdict"] != "accepted" for r in subset)
            rate = count / len(subset)
            ax.barh(i + offset, rate, height=0.28, color=color)
            ax.text(rate + 0.012, i + offset, f"{count}/{len(subset)}", va="center", fontsize=8)
    ax.set(yticks=range(len(groups)), yticklabels=[g[1] for g in groups], xlim=(0, 1.13), xticks=[0, .25, .5, .75, 1])
    ax.invert_yaxis()
    ax.xaxis.set_major_formatter(PercentFormatter(1))
    ax.grid(axis="x", color="#DFE7E9")
    fig.legend(handles=[Patch(color=BLUE, label="x402 baseline"), Patch(color=TEAL, label="VeriPay")],
               loc="lower center", ncol=2)
    return fig


def breakdown(rows):
    paired = [r for r in rows if not r["malicious"]]
    stages = [("registry", "ERC-8004 lookup", "#476B98"), ("policy", "Policy gate", "#A97A1E"),
              ("settle", "x402 verify + settle", "#4C9B95"), ("prove", "zkML prove", "#214E52"),
              ("verify", "On-chain verify", "#8D679B"), ("otherMs", "Other request work", "#BCC8CD")]
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.7), gridspec_kw={"width_ratios": [1.25, 1]})
    fig.subplots_adjust(left=0.11, right=0.97, top=0.66, bottom=0.29, wspace=0.40)
    heading(fig, "Where a benign paid request spends time",
            f"Arithmetic means across {len(paired)} paired inputs. The right panel expands four measured stages.")
    for ax, detail in zip(axes, [False, True]):
        for y, arm in enumerate(["baseline", "guarded"]):
            totals = 0
            for key, _, color in stages:
                if detail and key in ("prove", "otherMs"):
                    continue
                values = [r[arm][key] if key == "otherMs" else r[arm]["stages"][key] for r in paired]
                width = mean(values) / (1 if detail else 1000)
                ax.barh(y, width, left=totals, height=0.41, color=color)
                totals += width
            ax.text(totals, y, (" %.0f" if detail else " %.2f") % totals, va="center", fontsize=8)
        ax.set(yticks=[0, 1], yticklabels=["x402", "VeriPay"], xlabel="Selected stages (ms)" if detail else "End-to-end (s)")
        ax.set_xlim(0, ax.get_xlim()[1] * 1.11)
        ax.invert_yaxis()
        ax.grid(axis="x", color="#DFE7E9")
    fig.legend(handles=[Patch(color=color, label=label) for _, label, color in stages],
               loc="lower center", ncol=3, bbox_to_anchor=(0.50, 0.02), fontsize=8.5)
    return fig


def gpu_zkml_comparison(summary):
    configs = summary["configs"]
    labels = [f"{cell['model']}\n{cell['target']}" for cell in configs]
    fig, (cold, warm) = plt.subplots(1, 2, figsize=(11.4, 4.7))
    fig.subplots_adjust(left=0.08, right=0.97, top=0.74, bottom=0.22, wspace=0.29)
    heading(fig, "CPU and CUDA proof latency", "Six matched circuits. Warm bars show p50, with markers at p95.")
    for offset, device, color in [(-0.18, "cpu", BLUE), (0.18, "gpu", TEAL)]:
        x = [index + offset for index in range(len(labels))]
        cold.bar(x, [cell[device]["cold_ms"] / 1000 for cell in configs], width=0.34, color=color)
        warm.bar(x, [cell[device]["warm_p50_ms"] / 1000 for cell in configs], width=0.34, color=color)
        warm.scatter(x, [cell[device]["warm_p95_ms"] / 1000 for cell in configs], marker="_", s=55, color=INK, zorder=3)
    for ax, label in ((cold, "Cold proof (s)"), (warm, "Warm proof (s)")):
        ax.set(xticks=range(len(labels)), xticklabels=labels, ylabel=label)
        ax.grid(axis="y", color="#DFE7E9")
    fig.legend(handles=[Patch(color=BLUE, label="CPU"), Patch(color=TEAL, label="CUDA")],
               loc="lower center", ncol=2)
    return fig


def gpu_e2e_comparison(latency):
    fig, ax = plt.subplots(figsize=(8.4, 4.6))
    fig.subplots_adjust(left=0.10, right=0.96, top=0.72, bottom=0.24)
    heading(fig, "VeriPay latency for benign paid requests",
            f"{latency['cpu']['n']} matched cases per device. Bars show p50, with markers at p95.")
    for offset, device, color in [(-0.19, "cpu", BLUE), (0.19, "gpu", TEAL)]:
        data = latency[device]
        x = [offset, 1 + offset]
        ax.bar(x, [data["p50Ms"] / 1000, data["proveP50Ms"] / 1000], width=0.34, color=color)
        ax.scatter(x, [data["p95Ms"] / 1000, data["proveP95Ms"] / 1000], marker="_", s=75, color=INK, zorder=3)
    ax.set(xticks=[0, 1], xticklabels=["End-to-end purchase", "zkML proof"], ylabel="Latency (s)")
    ax.grid(axis="y", color="#DFE7E9")
    fig.legend(handles=[Patch(color=BLUE, label="CPU"), Patch(color=TEAL, label="CUDA")],
               loc="lower center", ncol=2)
    return fig


def render(directory, figures):
    with TemporaryDirectory(dir=directory) as tmp:
        for name, build, data in figures:
            fig = build(data)
            fig.savefig(Path(tmp) / f"{name}.png", dpi=300)
            plt.close(fig)
        for path in sorted(Path(tmp).glob("*.png")):
            path.replace(directory / path.name)
            print(f"Rendered {path.name} at 300 dpi")


def plot_paired(directory):
    if directory.resolve().is_relative_to(REFERENCE_CSV.parent.resolve()):
        raise ValueError("Paired figures must be written outside the CPU reference directory")
    trials = read_csv(directory / "zkml_paired_bench.csv")
    summary = json.loads((directory / "zkml_paired_summary.json").read_text())
    reconcile(summary, paired_summary(trials), "paired summary")
    if not summary["configs"] or any("cpu" not in cell or "gpu" not in cell for cell in summary["configs"]):
        raise ValueError("GPU comparison figures require both devices in each circuit configuration")
    latency = {}
    for device in ("cpu", "gpu"):
        data = json.loads((directory / f"security_bench_{device}.json").read_text())
        if data["device"] != device:
            raise ValueError(f"Security observations do not report {device} mode")
        latency[device] = benign_latency(data["rows"])
        if "benignVeriPayLatency" in data:
            reconcile(data["benignVeriPayLatency"], latency[device], f"{device} benign latency")
    render(directory, [(PAIRED_FIGURES[0], gpu_zkml_comparison, summary),
                       (PAIRED_FIGURES[1], gpu_e2e_comparison, latency)])


def main():
    with (RESULTS / "zkml_bench.csv").open() as f:
        trials = list(csv.DictReader(f))
    rows = json.loads((RESULTS / "security_bench.json").read_text())["rows"]
    render(RESULTS, [("fig1_zkml_tradeoff", tradeoff, trials), ("fig2_security_comparison", comparison, rows),
                     ("fig3_latency_breakdown", breakdown, rows)])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--paired-dir", type=Path)
    options = parser.parse_args()
    if options.paired_dir:
        plot_paired(options.paired_dir)
    else:
        main()
