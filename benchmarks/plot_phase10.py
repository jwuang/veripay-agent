"""Plot the measurements reconciled by phase10.py."""
from plot_results import BLUE, INK, TEAL, heading, plt, render


def ablation(result):
    fig, (recall, errors) = plt.subplots(1, 2, figsize=(11, 5.4), gridspec_kw={"width_ratios": [1.6, 1]})
    fig.subplots_adjust(left=.20, right=.97, top=.72, bottom=.18, wspace=.49)
    heading(fig, "What each check detects", "Left: decision replay on the 80-case corpus. Right: separate generated controls, not payments.")
    names = list(result["ablation"])
    values = [result["ablation"][name]["tp"] for name in names]
    bars = recall.barh(names, values, color=[TEAL if name == "Full" else BLUE for name in names])
    recall.bar_label(bars, padding=4)
    recall.invert_yaxis()
    recall.set(xlabel="Adverse cases detected / 60", xlim=(0, 69))
    for index, (family, metrics) in enumerate(result["controls"].items()):
        bars = errors.bar([index], [metrics["fp"]], width=.55, color=TEAL)
        errors.bar_label(bars, padding=4)
    errors.set(xticks=[0, 1], xticklabels=["Quote", "Text"], ylabel="False alarms / 250 benign inputs", ylim=(0, 30))
    return fig


def settlement(result):
    data = result["economics"]
    fig, (debit, gas) = plt.subplots(1, 2, figsize=(11, 5.4), gridspec_kw={"width_ratios": [1, 2]})
    fig.subplots_adjust(left=.08, right=.97, top=.72, bottom=.22, wspace=.36)
    heading(fig, "Principal protection and transaction cost",
            "40 paired Anvil orders. Token debits exclude Gas. Non-delivery: HTTP 502 vs. triggered expiry refund.")
    for index, (arm, color) in enumerate([("upfront", BLUE), ("escrow", TEAL)]):
        values = data[arm]
        bars = debit.bar([index], [values["failureDebitMicro"] / 1e6], width=.55, color=color)
        debit.bar_label(bars, fmt="%.2f", padding=4)
        positions = [pos + .35 * (index - .5) for pos in range(4)]
        gas.bar(positions, [values["medianGas"][key] / 1000 for key in ("valid", "mutated", "unrelated", "timeout")],
                width=.34, color=color, label=arm.title())
    debit.set(xticks=[0, 1], xticklabels=["Upfront", "Escrow"], ylim=(0, .35), ylabel="Total MockUSDC debited on 30 failures")
    gas.set(xticks=range(4), xticklabels=["Valid", "Mutated", "Other input", "Non-delivery"],
            ylabel="Median total Gas (thousands)")
    gas.legend(loc="upper right", frameon=False)
    return fig


def cpu(result):
    fig, axis = plt.subplots(figsize=(10, 5.2))
    fig.subplots_adjust(left=.11, right=.96, top=.72, bottom=.22)
    heading(fig, "Repeated CPU proof generation", "Ryzen 9 7945HX, four Rayon threads. Three inputs × ten warm repetitions per configuration.")
    labels = [row["model"] + "\n" + row["target"] for row in result["cpu"]]
    cells = [row["cpu"] for row in result["cpu"]]
    axis.bar(labels, [cell["warm_p50_ms"] / 1000 for cell in cells], width=.55, color=TEAL, label="Warm p50")
    axis.scatter(labels, [cell["warm_p95_ms"] / 1000 for cell in cells], marker="_", s=130, color=INK, label="Warm p95")
    axis.scatter(labels, [cell["cold_ms"] / 1000 for cell in cells], marker="D", color=BLUE, label="One cold proof")
    axis.set(ylabel="Proving time (seconds)")
    axis.legend(frameon=False, loc="upper left")
    return fig


def plot(directory, result):
    render(directory, [("fig_ablation", ablation, result), ("fig_principal_gas", settlement, result),
                       ("fig_cpu_repeats", cpu, result)])
