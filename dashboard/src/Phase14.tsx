import { useState } from "react";
import { controls as checks, load as timings } from "../../benchmarks/results-phase14/summary.json";
import summary from "../../benchmarks/results-phase14/summary.json?url";
import load from "../../benchmarks/results-phase14/load.json?url";
import orders from "../../benchmarks/results-phase14/economics.json?url";
import controls from "../../benchmarks/results-phase14/controls.json?url";
import corpus from "../../benchmarks/holdout14.json?url";
import holdoutFigure from "../../benchmarks/results-phase14/fig_holdout.png";
import loadFigure from "../../benchmarks/results-phase14/fig_load.png";
import costFigure from "../../benchmarks/results-phase14/fig_failure_cost.png";

const figures = [
  { label: "Language results", src: holdoutFigure, alt: "Adverse and benign messages flagged in Chinese and English" },
  { label: "Concurrent buyers", src: loadFigure, alt: "Completed purchases per second and p50, p95 and p99 request latency" },
  { label: "Earlier failure costs", src: costFigure, alt: "Expected failed-delivery loss and total Gas as the failure rate increases" },
];
const seconds = (ms: number) => (ms / 1000).toFixed(2);

export default function Phase14() {
  const [figure, setFigure] = useState(0);
  const { text } = checks;
  return <section className="phase10-bench" aria-labelledby="phase14-title">
    <h3 id="phase14-title">How long do buyers wait?</h3>
    <p className="source">This earlier run used one CPU prover before payment-backed reviews. Each row includes {timings[0].count} verified purchases. CPU and peak memory cover the prover process.</p>
    <div className="table-wrap"><table aria-label="Payment load measurements">
      <thead><tr><th>Buyers</th><th>Orders/s</th><th>p50 (s)</th><th>p95 (s)</th><th>p99 (s)</th>
        <th>Avg. cores</th><th>Peak MiB</th></tr></thead>
      <tbody>{timings.map(r => <tr key={r.concurrency}>
        <td>{r.concurrency}</td><td>{r.purchasesPerSecond.toFixed(3)}</td><td>{seconds(r.p50Ms)}</td>
        <td>{seconds(r.p95Ms)}</td><td>{seconds(r.p99Ms)}</td><td>{r.meanProverCores.toFixed(2)}</td>
        <td>{r.peakProverMiB.toFixed(1)}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="source">On Chinese and English messages, the earlier filter flagged {text.tp}/{text.tp + text.fn} adverse messages
      and {text.fp}/{text.fp + text.tn} benign messages (F1 {text.f1.toFixed(3)}). These offline decisions cover text only.</p>
    <p className="source"><a href={summary} download="phase14-summary.json">Load study summary</a> ·{" "}
      <a href={load} download="load.json">Purchase timings</a> · <a href={orders} download="phase14-orders.json">Load study order pairs</a> ·{" "}
      <a href={corpus} download="holdout14.json">Labeled messages</a> · <a href={controls} download="controls.json">Control results</a></p>
    <details className="figures"><summary>Load and earlier experiments</summary>
      <div role="group" aria-label="Choose a reference figure">{figures.map((item, i) =>
        <button key={item.label} aria-pressed={i === figure} onClick={() => setFigure(i)}>{item.label}</button>)}</div>
      <img src={figures[figure].src} alt={figures[figure].alt}/>
    </details>
  </section>;
}
