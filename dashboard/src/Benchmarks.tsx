import Phase14 from "./Phase14";
import { lazy, Suspense, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import csv from "../../benchmarks/results/zkml_bench.csv?raw";
import csvUrl from "../../benchmarks/results/zkml_bench.csv?url";
import securityUrl from "../../benchmarks/results/security_bench.json?url";
import tradeoff from "../../benchmarks/results/fig1_zkml_tradeoff.png";
import security from "../../benchmarks/results/fig2_security_comparison.png";
import latency from "../../benchmarks/results/fig3_latency_breakdown.png";
import phase10Raw from "../../benchmarks/results-phase10/summary.json?raw";
import phase10SummaryUrl from "../../benchmarks/results-phase10/summary.json?url";
import economicsUrl from "../../benchmarks/results-phase10/economics.json?url";
import ablationFig from "../../benchmarks/results-phase10/fig_ablation.png";
import principalGasFig from "../../benchmarks/results-phase10/fig_principal_gas.png";
import cpuRepeatsFig from "../../benchmarks/results-phase10/fig_cpu_repeats.png";

const FirewallReview = lazy(() => import("./FirewallReview"));

interface Phase10ArmSummary {
  pairs: number;
  failedDeliveries: number;
  chargedFailures: number;
  failureDebitMicro: number;
  failureChargeRate: number;
  medianGas: { valid: number; mutated: number; unrelated: number; timeout: number };
}
interface Phase10Summary {
  controls: { quote: { fp: number; tn: number; tp: number; fn: number }; text: { fp: number; tn: number; tp: number; fn: number } };
  economics: { upfront: Phase10ArmSummary; escrow: Phase10ArmSummary };
}
const phase10: Phase10Summary = JSON.parse(phase10Raw);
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
const phase10Figures = [
  { title: "Decision ablation", src: ablationFig, alt: "Adverse detection across policy, text, EVM and bound verification checks alongside offline control false alarms" },
  { title: "Upfront vs. escrow", src: principalGasFig, alt: "Paired failed-delivery buyer debits and median total Gas for upfront x402 versus proof-conditioned escrow" },
  { title: "CPU repeats", src: cpuRepeatsFig, alt: "Cold, warm p50 and warm p95 CPU proving latencies across six model and calibration configurations" },
];
export default function Benchmarks() {
  const [metric, setMetric] = useState("prove_ms");
  const [figure, setFigure] = useState(0);
  const [phase10Figure, setPhase10Figure] = useState(0);
  const unit = metric === "prove_ms" ? "ms" : "Gas";
  const { upfront, escrow } = phase10.economics;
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
      <h3>Upfront vs. proof-conditioned escrow (Phase 10)</h3>
      <p className="source">
        {upfront.pairs} paired Anvil orders across four scenarios ({upfront.failedDeliveries} failed deliveries per arm). Offline controls: {phase10.controls.quote.fp}/{phase10.controls.quote.fp + phase10.controls.quote.tn} quote and {phase10.controls.text.fp}/{phase10.controls.text.fp + phase10.controls.text.tn} text false alarms.{" "}
        <a href={phase10SummaryUrl} download="summary.json">Phase 10 summary JSON</a> · <a href={economicsUrl} download="economics.json">Paired settlement JSON</a>
      </p>
      <div className="table-wrap phase10-table"><table><thead><tr><th>Metric</th><th>Upfront x402</th><th>Proof-conditioned escrow</th></tr></thead><tbody>
        <tr><td>Failed-delivery buyer debits</td><td>{formatUsd(upfront.failureDebitMicro)}</td><td>{formatUsd(escrow.failureDebitMicro)}</td></tr>
        <tr><td>Failure charge rate</td><td>{(upfront.failureChargeRate * 100).toFixed(0)}% ({upfront.chargedFailures}/{upfront.failedDeliveries})</td><td>{(escrow.failureChargeRate * 100).toFixed(0)}% ({escrow.chargedFailures}/{escrow.failedDeliveries})</td></tr>
        <tr><td>Valid median total Gas</td><td>{formatInt.format(upfront.medianGas.valid)}</td><td>{formatInt.format(escrow.medianGas.valid)}</td></tr>
        <tr><td>Mutated-proof median Gas</td><td>{formatInt.format(upfront.medianGas.mutated)}</td><td>{formatInt.format(escrow.medianGas.mutated)}</td></tr>
      </tbody></table></div>
      <details className="figures"><summary>Phase 10 figures</summary><div role="group" aria-label="Choose a Phase 10 figure">
        {phase10Figures.map((f, i) => <button key={f.title} aria-pressed={i === phase10Figure} onClick={() => setPhase10Figure(i)}>{f.title}</button>)}</div>
        <img src={phase10Figures[phase10Figure].src} alt={phase10Figures[phase10Figure].alt}/></details>
    </div>
    <Phase14/>
    <Suspense fallback={<p>Loading the text firewall…</p>}><FirewallReview/></Suspense>
  </div>;
}
