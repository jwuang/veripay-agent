import { type Decision, type EscrowScenarioName, type ScenarioName, scenarios } from "./types";

const icons = {
  normal: "M4 12h16M14 6l6 6-6 6M4 5V3h16v2M4 19v2h16v-2",
  overcharge: "M3 6h18v13H3zM3 10h18M7 15h4M17 14v2",
  fake_proof: "M12 3l8 3v6q0 5-8 9-8-4-8-9V6zM9 10l6 6m0-6-6 6",
  prompt_injection: "M3 4h18v13H9l-5 4v-4H3zM7 9l2 2-2 2m5 0h4",
  valid: "M12 3l8 3v6q0 5-8 9-8-4-8-9V6zM8 12l3 3 5-6",
  mutated: "M5 3h10l4 4v14H5zM14 3v5h5M9 12l5 5m0-5-5 5",
  unrelated: "M3 6h5l8 12h5m-4-4 4 4-4 4M3 18h5l2-3m4-6 2-3h5m-4-4 4 4-4 4",
  timeout: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
};

export function ScenarioIcon({ name }: { name: ScenarioName | EscrowScenarioName }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}

export default function DecisionTrace({ row }: { row: Decision }) {
  const blocked = row.status === "blocked";
  const proofFailed = row.nativeValid === false || row.onchainValid === false;
  const verified = row.nativeValid && row.onchainValid;
  const steps = [
    ["Quote", row.http[0] === 402 ? "HTTP 402" : "No quote", row.http[0] === 402 ? "ok" : ""],
    ["Signature", blocked ? "Blocked" : row.signatures ? "Signed" : "Unconfirmed", blocked ? "stop" : row.signatures ? "ok" : ""],
    ["Settlement", row.settlementTx ? "Paid" : blocked ? "No charge" : "Unconfirmed", row.settlementTx ? "ok" : ""],
    ["Proof", proofFailed ? "Invalid" : verified ? "Verified" : "No verdict", proofFailed ? "fail" : verified ? "ok" : ""],
  ];
  return <section className="trace" aria-label="Latest request">
    <div className="trace-title"><small>Latest request</small><b>{scenarios[row.scenario]}</b></div>
    <ol>{steps.map(([step, value, tone]) => <li key={step} className={tone}>
      <span aria-hidden="true">{tone === "ok"
        ? <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="m3 8 3 3 7-7"/></svg>
        : tone ? "!" : "–"}</span>
      <div><small>{step}</small><b>{value}</b></div>
    </li>)}</ol>
  </section>;
}
