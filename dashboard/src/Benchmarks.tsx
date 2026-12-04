import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import csv from "../../benchmarks/results/zkml_bench.csv?raw";
import csvUrl from "../../benchmarks/results/zkml_bench.csv?url";
import securityUrl from "../../benchmarks/results/security_bench.json?url";
import tradeoff from "../../benchmarks/results/fig1_zkml_tradeoff.png";
import security from "../../benchmarks/results/fig2_security_comparison.png";
import latency from "../../benchmarks/results/fig3_latency_breakdown.png";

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
export default function Benchmarks() {
  const [metric, setMetric] = useState("prove_ms");
  const [figure, setFigure] = useState(0);
  const unit = metric === "prove_ms" ? "ms" : "Gas";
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
  </div>;
}
