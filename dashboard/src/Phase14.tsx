import { useState } from "react";
import raw from "../../benchmarks/results-phase14/summary.json?raw";
import summary from "../../benchmarks/results-phase14/summary.json?url";
import load from "../../benchmarks/results-phase14/load.json?url";
import orders from "../../benchmarks/results-phase14/economics.json?url";
import controls from "../../benchmarks/results-phase14/controls.json?url";
import corpus from "../../benchmarks/holdout14.json?url";
import holdoutFigure from "../../benchmarks/results-phase14/fig_holdout.png";
import loadFigure from "../../benchmarks/results-phase14/fig_load.png";
import costFigure from "../../benchmarks/results-phase14/fig_failure_cost.png";

type Summary = {
  controls: { text: { tp: number; fn: number; fp: number; tn: number; f1: number } };
  load: { concurrency: number; count: number; purchasesPerSecond: number; p50Ms: number; p95Ms: number; p99Ms: number;
    meanProverCores: number; peakProverMiB: number }[];
  costs: Record<"escrow" | "upfront", { curve: { lossMicro: number; gas: number }[] }>;
};
const data: Summary = JSON.parse(raw);
const figures = [
  { label: "Language results", src: holdoutFigure, alt: "Adverse and benign messages flagged in Chinese and English" },
  { label: "Concurrent buyers", src: loadFigure, alt: "Completed purchases per second and p50, p95 and p99 request latency" },
  { label: "Failure costs", src: costFigure, alt: "Expected failed-delivery loss and total Gas as the failure rate increases" },
];
const seconds = (ms: number) => (ms / 1000).toFixed(2);
const gas = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export default function Phase14() {
  const [percent, setPercent] = useState(10);
  const [figure, setFigure] = useState(0);
  const { text } = data.controls;
  return <section className="phase10-bench" aria-labelledby="phase14-title">
    <h3 id="phase14-title">Payment reliability under load (Phase 14)</h3>
    <p className="source">Each row includes {data.load[0].count} verified purchases. CPU and peak memory cover the prover process.</p>
    <div className="table-wrap"><table aria-label="Payment load measurements">
      <thead><tr><th>Buyers</th><th>Orders/s</th><th>p50 (s)</th><th>p95 (s)</th><th>p99 (s)</th>
        <th>Avg. cores</th><th>Peak MiB</th></tr></thead>
      <tbody>{data.load.map(r => <tr key={r.concurrency}>
        <td>{r.concurrency}</td><td>{r.purchasesPerSecond.toFixed(3)}</td><td>{seconds(r.p50Ms)}</td>
        <td>{seconds(r.p95Ms)}</td><td>{seconds(r.p99Ms)}</td><td>{r.meanProverCores.toFixed(2)}</td>
        <td>{r.peakProverMiB.toFixed(1)}</td>
      </tr>)}</tbody>
    </table></div>
    <div className="failure-model">
      <label htmlFor="failure-rate">Assumed delivery failure rate</label>
      <strong>{percent}%</strong>
      <input id="failure-rate" type="range" min="0" max="100" value={percent}
        aria-valuetext={percent + "%"} onChange={event => setPercent(event.target.valueAsNumber)}/>
      <div className="failure-outcomes" aria-live="polite">
        {(["upfront", "escrow"] as const).map(arm => {
          const point = data.costs[arm].curve[percent];
          return <div key={arm}><b>{arm === "upfront" ? "Upfront" : "Escrow"}</b>
            <strong>{(point.lossMicro / 1000).toFixed(2)} MockUSDC</strong>
            <span>lost per 1,000 orders</span>
            <span>{gas.format(point.gas)} Gas / order</span>
          </div>;
        })}
      </div>
      <p>Estimates use 40 measured pairs and an equal mix of invalid proofs, other inputs and non-delivery.
        Loss excludes successful purchases and Gas. Moving the slider sends no transactions.</p>
    </div>
    <p className="source">On Chinese and English messages, the Phase 14 filter flagged {text.tp}/{text.tp + text.fn} adverse messages
      and {text.fp}/{text.fp + text.tn} benign messages (F1 {text.f1.toFixed(3)}). These offline decisions cover text only.</p>
    <p className="source"><a href={summary} download="phase14-summary.json">Phase 14 summary</a> ·{" "}
      <a href={load} download="load.json">Purchase timings</a> · <a href={orders} download="phase14-orders.json">Order pairs</a> ·{" "}
      <a href={corpus} download="holdout14.json">Labeled messages</a> · <a href={controls} download="controls.json">Control results</a></p>
    <details className="figures"><summary>Phase 14 figures</summary>
      <div role="group" aria-label="Choose a Phase 14 figure">{figures.map((item, i) =>
        <button key={item.label} aria-pressed={i === figure} onClick={() => setFigure(i)}>{item.label}</button>)}</div>
      <img src={figures[figure].src} alt={figures[figure].alt}/>
    </details>
  </section>;
}
