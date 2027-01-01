import Phase14 from "./Phase14";
import { lazy, Suspense, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import csv from "../../benchmarks/results/zkml_bench.csv?raw";
import csvUrl from "../../benchmarks/results/zkml_bench.csv?url";
import securityUrl from "../../benchmarks/results/security_bench.json?url";
import tradeoff from "../../benchmarks/results/fig1_zkml_tradeoff.png";
import security from "../../benchmarks/results/fig2_security_comparison.png";
import latency from "../../benchmarks/results/fig3_latency_breakdown.png";
import snapshot from "../../benchmarks/results-settlement/summary.json";
import snapshotUrl from "../../benchmarks/results-settlement/summary.json?url";
import pairsUrl from "../../benchmarks/results-settlement/economics.json?url";
import settlementFig from "../../benchmarks/results-settlement/settlement.png";
import costFig from "../../benchmarks/results-settlement/failure_cost.png";
import { controls, economics as original } from "../../benchmarks/results-phase10/summary.json";
import phase10SummaryUrl from "../../benchmarks/results-phase10/summary.json?url";
import economicsUrl from "../../benchmarks/results-phase10/economics.json?url";
import ablationFig from "../../benchmarks/results-phase10/fig_ablation.png";
import principalGasFig from "../../benchmarks/results-phase10/fig_principal_gas.png";
import cpuRepeatsFig from "../../benchmarks/results-phase10/fig_cpu_repeats.png";

const FirewallReview = lazy(() => import("./FirewallReview"));

const premium = (arms: typeof snapshot.economics) =>
  ((arms.escrow.medianGas.valid / arms.upfront.medianGas.valid - 1) * 100).toFixed(1);
const formatInt = new Intl.NumberFormat("en-US");
const formatUsd = (micro: number) => (micro / 1e6).toFixed(2) + " MockUSDC";

const [header, ...lines] = csv.trim().split(/\r?\n/);
const columns = header.split(",");
const trials = lines.map(line => Object.fromEntries(line.split(",").map((value, index) => [columns[index], value])));
function chartRows(metric: string) {
  return [...new Set(trials.map(row => row.model))].map(model => {
    function median(target: string) {
      const nums = trials.filter(row => row.model === model && row.target === target)
        .map(row => Number(row[metric])).sort((a, b) => a - b);
      const mid = Math.floor(nums.length / 2);
      return (nums[mid] + nums[Math.floor((nums.length - 1) / 2)]) / 2;
    }
    return { model, Resources: median("resources"), Accuracy: median("accuracy") };
  });
}
const figures = [
  { title: "Proof cost", src: tradeoff, alt: "CPU proving time and full verification transaction Gas for six model and calibration configurations" },
  { title: "Guardrail recall", src: security, alt: "Baseline and guarded rejection rates across four categories of labeled cases" },
  { title: "Request latency", src: latency, alt: "Mean stage durations for baseline and guarded clients across 20 pairs of benign requests" },
];
const comparisonFigures = [
  { title: "Settlement outcomes", src: settlementFig, alt: "Buyer loss after refunds and median total gas per scenario" },
  { title: "Failure estimates", src: costFig, alt: "Estimated principal loss and mean gas by assumed delivery failure rate" },
  { title: "Decision ablation", src: ablationFig, alt: "Adverse detection across policy, text, EVM and bound verification checks alongside offline control false alarms" },
  { title: "Earlier settlement", src: principalGasFig, alt: "Paired failed-delivery buyer debits and median total Gas for upfront x402 versus proof-conditioned escrow" },
  { title: "CPU repeats", src: cpuRepeatsFig, alt: "Cold, warm p50 and warm p95 CPU proving latencies across six model and calibration configurations" },
];
export default function Benchmarks() {
  const [metric, setMetric] = useState("prove_ms");
  const [figure, setFigure] = useState(0);
  const [comparisonFigure, setComparisonFigure] = useState(0);
  const unit = metric === "prove_ms" ? "ms" : "Gas";
  const [percent, setPercent] = useState(10);
  const { upfront, escrow } = snapshot.economics;
  return <div className="bench">
    <div className="chart-title"><h3>Median cost by model</h3><label>Measure <select value={metric} onChange={e => setMetric(e.target.value)}>
      <option value="prove_ms">Proving time (ms)</option><option value="receipt_gas">Verification Gas</option></select></label></div>
    <div className="legend"><span>Resources calibration</span><span>Accuracy calibration</span></div>
    <div className="chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={chartRows(metric)} margin={{ top: 14, right: 10, bottom: 2, left: 8 }}>
      <CartesianGrid vertical={false} stroke="#dbe4ea" strokeDasharray="2 3"/><XAxis dataKey="model" axisLine={false} tickLine={false}/>
      <YAxis width={64} axisLine={false} tickLine={false} tickFormatter={v => Number(v).toLocaleString("en-US")}/>
      <Tooltip formatter={v => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " " + unit}/>
      <Bar dataKey="Resources" fill="#216e72" maxBarSize={38} isAnimationActive={false}/><Bar dataKey="Accuracy" fill="#4264aa" maxBarSize={38} isAnimationActive={false}/>
    </BarChart></ResponsiveContainer></div>
    <p className="source">Three measured proofs per model and calibration target. <a href={csvUrl} download="zkml_bench.csv">Raw zkML CSV</a> · <a href={securityUrl} download="security_bench.json">Paired security JSON</a></p>
    <details className="figures"><summary>Published benchmark figures</summary><div role="group" aria-label="Choose a figure">
      {figures.map((f,i) => <button key={f.title} aria-pressed={i === figure} onClick={() => setFigure(i)}>{f.title}</button>)}</div>
      <img src={figures[figure].src} alt={figures[figure].alt}/></details>
    <div className="phase10-bench">
      <h3>What does escrow cost?</h3>
      <p className="source">
        {upfront.pairs} matched pairs on Anvil · {snapshot.generatedAt.slice(0, 10)} · {snapshot.revision.slice(0, 7)}.
        Escrow returned the principal on all {escrow.failedDeliveries} failed deliveries, including explicit refunds after expiry.
        Across {upfront.pairs - upfront.failedDeliveries} successful pairs, median total gas was {premium(snapshot.economics)}% higher with escrow.
      </p>
      <p className="source">
        <a href={snapshotUrl} download="settlement-summary.json">Settlement summary</a> · <a href={pairsUrl} download="settlement-pairs.json">Matched orders</a>
      </p>
      <div className="table-wrap phase10-table"><table aria-label="Settlement outcomes"><thead><tr><th>Metric</th><th>Upfront x402</th><th>Proof-conditioned escrow</th></tr></thead><tbody>
        <tr><td>Failed-delivery buyer debits</td><td>{formatUsd(upfront.failureDebitMicro)}</td><td>{formatUsd(escrow.failureDebitMicro)}</td></tr>
        <tr><td>Failure charge rate</td><td>{(upfront.failureChargeRate * 100).toFixed(0)}% ({upfront.chargedFailures}/{upfront.failedDeliveries})</td><td>{(escrow.failureChargeRate * 100).toFixed(0)}% ({escrow.chargedFailures}/{escrow.failedDeliveries})</td></tr>
        <tr><td>Successful order · median gas</td><td>{formatInt.format(upfront.medianGas.valid)}</td><td>{formatInt.format(escrow.medianGas.valid)}</td></tr>
        <tr><td>Altered proof · median gas</td><td>{formatInt.format(upfront.medianGas.mutated)}</td><td>{formatInt.format(escrow.medianGas.mutated)}</td></tr>
        <tr><td>Different inputs · median gas</td><td>{formatInt.format(upfront.medianGas.unrelated)}</td><td>{formatInt.format(escrow.medianGas.unrelated)}</td></tr>
        <tr><td>No delivery · median gas</td><td>{formatInt.format(upfront.medianGas.timeout)}</td><td>{formatInt.format(escrow.medianGas.timeout)}</td></tr>
      </tbody></table></div>
      <div className="failure-model">
        <label htmlFor="failure-rate">Assumed delivery failure rate</label>
        <strong>{percent}%</strong>
        <input id="failure-rate" type="range" min="0" max="100" value={percent}
          aria-valuetext={percent + "%"} onChange={event => setPercent(event.target.valueAsNumber)}/>
        <div className="failure-outcomes" aria-live="polite">
          {(["upfront", "escrow"] as const).map(arm => {
            const point = snapshot.costs[arm].curve[percent];
            return <div key={arm}><b>{arm === "upfront" ? "Upfront" : "Escrow"}</b>
              <strong>{(point.lossMicro / 1000).toFixed(2)} MockUSDC</strong>
              <span>lost per 1,000 orders</span>
              <span>{formatInt.format(Math.round(point.gas))} Gas / order</span>
            </div>;
          })}
        </div>
        <p>Estimates use the {upfront.pairs} pairs above and an equal mix of invalid proofs, other inputs and non-delivery.
          The model assumes every refund completes. Loss excludes successful purchases and gas. Moving the slider sends no transactions.</p>
      </div>
      <p className="source">
        In the earlier run the gap was {premium(original)}%. The upfront path now records payment references for reviews.
        The original study recorded {controls.quote.fp}/{controls.quote.fp + controls.quote.tn} quote and {controls.text.fp}/{controls.text.fp + controls.text.tn} text false alarms.{" "}
        <a href={phase10SummaryUrl} download="summary.json">Original study summary</a> · <a href={economicsUrl} download="economics.json">Original matched orders</a>
      </p>
      <details className="figures"><summary>Settlement and control charts</summary><div role="group" aria-label="Choose a comparison figure">
        {comparisonFigures.map((f, i) => <button key={f.title} aria-pressed={i === comparisonFigure} onClick={() => setComparisonFigure(i)}>{f.title}</button>)}</div>
        <img src={comparisonFigures[comparisonFigure].src} alt={comparisonFigures[comparisonFigure].alt}/></details>
    </div>
    <Phase14/>
    <Suspense fallback={<p>Loading the text firewall…</p>}><FirewallReview/></Suspense>
  </div>;
}
