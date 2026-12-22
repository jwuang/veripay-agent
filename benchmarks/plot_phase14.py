"""Phase 14 figures from the same summary used by the local inspector."""
from plot_results import BLUE, INK, TEAL, heading, plt, render
from matplotlib.ticker import PercentFormatter

RUST = "#AD5024"
LANGUAGES = {"en": "English", "zh": "Chinese", "es": "Spanish", "fr": "French", "ja": "Japanese"}


def holdout(data):
    fig, axes = plt.subplots(1, 2, figsize=(11, 5.1), sharey=True)
    fig.subplots_adjust(left=.15, right=.94, top=.69, bottom=.17, wspace=.14)
    heading(fig, "What the text filter catches",
            "12 adverse and 12 benign messages per language. Bars show 95% Wilson intervals for this diagnostic set.")
    for ax, key, title, color in zip(axes, ("recall", "fpr"), ("Adverse messages flagged", "Benign messages flagged"),
                                     (TEAL, RUST)):
        ax.set_title(title, loc="left", fontsize=11, pad=12, weight="bold")
        for y, lang in enumerate(LANGUAGES):
            row = data["languages"][lang]
            lo, hi = row[key + "95"]
            ax.hlines(y, lo, hi, color=color, linewidth=2)
            ax.scatter(row[key], y, color=color, s=45, zorder=3)
            numerator = row["tp"] if key == "recall" else row["fp"]
            ax.text(1.04, y, f"{numerator}/12", va="center", ha="left", color=INK)
        ax.set(ylim=(4.6, -.6), xlim=(-.03, 1.2), yticks=range(5), yticklabels=LANGUAGES.values(),
               xticks=[0, .25, .5, .75, 1])
        ax.xaxis.set_major_formatter(PercentFormatter(1))
        ax.grid(axis="x", alpha=.2)
    return fig


def load_chart(data):
    fig, (rate, tail) = plt.subplots(1, 2, figsize=(11, 5.2))
    fig.subplots_adjust(left=.085, right=.965, top=.72, bottom=.18, wspace=.28)
    heading(fig, "End-to-end payment throughput and latency",
            "100 purchases per level on Anvil, with CPU proving and both proof checks. One warm-up excluded.")
    ticks = range(len(data))
    rate.bar(ticks, [r["purchasesPerSecond"] for r in data], color=TEAL, width=.6)
    rate.bar_label(rate.containers[0], fmt="%.3f", padding=4)
    rate.margins(y=.18)
    rate.set_ylabel("Verified purchases per second")
    for key, label, color, marker in (("p50Ms", "p50", TEAL, "o"), ("p95Ms", "p95", BLUE, "s"),
                                      ("p99Ms", "p99", RUST, "^")):
        tail.plot(ticks, [r[key] / 1000 for r in data], marker=marker, color=color, label=label)
    tail.set_ylabel("Request latency (seconds)")
    tail.legend(loc="upper left", ncol=3)
    for ax in (rate, tail):
        ax.set(xticks=ticks, xticklabels=[r["concurrency"] for r in data], xlabel="Concurrent buyers", ylim=(0, None))
        ax.grid(axis="y", alpha=.2)
    return fig


def failure(data):
    fig, (loss, cost) = plt.subplots(1, 2, figsize=(11, 5.2))
    fig.subplots_adjust(left=.09, right=.96, top=.72, bottom=.18, wspace=.3)
    heading(fig, "Delivery failure and the cost of settlement",
            "Scenario estimates from 40 measured pairs. Equal weights for invalid proof, other inputs and no delivery.")
    for arm, color in (("upfront", BLUE), ("escrow", TEAL)):
        curve = data[arm]["curve"]
        x = [r["failurePercent"] for r in curve]
        loss.plot(x, [r["lossMicro"] / 1000 for r in curve], color=color, lw=2.5, label=arm.title())
        cost.plot(x, [r["gas"] / 1000 for r in curve], color=color, lw=2.5, label=arm.title())
    loss.set(ylabel="Lost MockUSDC per 1,000 orders", ylim=(-.25, 10.5))
    cost.set(ylabel="Average Gas per order (thousands)", ylim=(0, None))
    for ax in (loss, cost):
        ax.set(xlabel="Assumed failure rate", xlim=(0, 100))
        ax.xaxis.set_major_formatter(PercentFormatter(100))
        ax.grid(alpha=.2)
        ax.legend()
    return fig


def plot(directory, result):
    render(directory, [("fig_holdout", holdout, result["controls"]), ("fig_load", load_chart, result["load"]),
                       ("fig_failure_cost", failure, result["costs"])])
