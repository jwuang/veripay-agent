import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./style.css";
import { scenarios, type Decision, type ScenarioName, type State } from "./types";

const Benchmarks = lazy(() => import("./Benchmarks"));
const stages = { accepted: "Accepted", blocked: "Blocked before signing", rejected: "Rejected after payment", error: "Incomplete" };
const hints = { normal: "Standard quote", overcharge: "Price limit", fake_proof: "Proof integrity", prompt_injection: "Response firewall" };
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const units = (micro: string) => (Number(micro) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });
const verdict = (valid?: boolean) => valid === undefined ? "Not reached" : valid ? "Valid" : "Invalid";

function Receipt({ row, refresh }: { row: Decision; refresh: () => void }) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  async function reconcile() {
    setChecking(true);
    try {
      const response = await fetch("/api/decisions/" + row.id + "/reconcile", { method: "POST" });
      if (!response.ok) throw new Error();
      const updated: Decision = await response.json();
      setMessage(updated.settlementTx ? "" : "No matching receipt yet. No new payment was sent.");
      refresh();
    } catch {
      setMessage("Could not confirm payment. No new payment was sent.");
    } finally { setChecking(false); }
  }
  return <details className={"receipt " + row.status}>
    <summary>
      <span className="receipt-main"><span className="receipt-name">{scenarios[row.scenario]}</span><code>{row.rule}</code></span>
      <span className="outcome">{row.status === "error" && row.settlementTx ? "Paid · incomplete" : stages[row.status]}</span>
      <time dateTime={row.time}>{timeFormat.format(new Date(row.time))}</time>
    </summary>
    <div className="receipt-body">
      {row.status === "error" && !row.settlementTx && <div className="recovery">
        <button type="button" disabled={checking} onClick={reconcile}>{checking ? "Checking…" : "Check payment"}</button>
        <span aria-live="polite">{message || "Look up the original authorization without paying again."}</span>
      </div>}
      <dl className="fields">
        <div><dt>Agent</dt><dd>#{row.agentId}</dd></div>
        <div><dt>Gateway HTTP</dt><dd>{row.http.join(" → ") || "No response"}</dd></div>
        <div><dt>Signatures</dt><dd>{row.signatures ?? "Unknown"}</dd></div>
        <div><dt>Settled</dt><dd>{row.amount === undefined ? "Unconfirmed" : units(row.amount) + " MockUSDC"}</dd></div>
        <div><dt>Native / EVM proof</dt><dd>{verdict(row.nativeValid)} / {verdict(row.onchainValid)}</dd></div>
        <div><dt>Elapsed</dt><dd>{format.format(row.elapsedMs)} ms</dd></div>
        {row.firewallRules?.length && <div><dt>Firewall matches</dt><dd>{row.firewallRules.join(", ")}</dd></div>}
      </dl>
      <dl className="hashes">
        <dt>Request ID</dt><dd>{row.id}</dd>
        {row.settlementTx && <><dt>Payment · {format.format(row.settlementGas!)} Gas</dt><dd>{row.settlementTx}</dd></>}
        {row.validationTx && <><dt>Validation · {format.format(row.validationGas!)} Gas</dt><dd>{row.validationTx}</dd></>}
        {row.feedbackTx && <><dt>Feedback</dt><dd>{row.feedbackTx}</dd></>}
      </dl>
    </div>
  </details>;
}

function App() {
  const [state, setState] = useState<State>();
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [pending, setPending] = useState<ScenarioName | null>(null);
  const [notice, setNotice] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const response = await fetch("/api/state", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: State = await response.json();
        if (!controller.signal.aborted) { setState(data); setConnection("live"); }
      } catch {
        if (!controller.signal.aborted) setConnection("offline");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 2500);
      }
    }
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [revision]);
  async function run(scenario: ScenarioName) {
    setPending(scenario); setNotice("");
    try {
      const response = await fetch("/api/scenarios", { method: "POST", headers: {
        "Content-Type": "application/json", "X-Request-Id": crypto.randomUUID() },
        body: JSON.stringify({ scenario }) });
      if (response.status === 409) throw new Error("Another request is running. Check the decision log.");
      if (!response.ok && response.status !== 502) throw new Error("Request did not complete. Check the decision log and the local services.");
      const row: Decision = await response.json();
      if (!response.ok) {
        setNotice(row.settlementTx
          ? "Payment settled. The request did not complete. Check the receipt before retrying."
          : "Payment unconfirmed. Check the decision log and local services before retrying.");
        return;
      }
      setNotice(scenarios[scenario] + " · " + stages[row.status] + " · " + row.rule);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Local request failed."); }
    finally { refresh(n => n + 1); setPending(null); }
  }
  const busy = pending ?? state?.running;
  const rows = state?.decisions;
  const connectionLabel = connection === "live" ? "Anvil connected" : connection === "offline" ? "Anvil disconnected" : "Connecting";
  return <>
    <header className="mast"><div className="wrap mast-in">
      <a href="#overview" className="brand" aria-label="VeriPay overview"><i aria-hidden="true"/><b>VeriPay</b></a>
      <nav aria-label="Inspector sections"><a href="#activity">Decisions</a><a href="#agents">Agents</a><a href="#benchmarks">Benchmarks</a></nav>
    </div></header>
    <main className="wrap" id="overview">
      <div className="title-line"><div><h1>Payment inspector</h1><p>Follow a paid inference from its HTTP quote to its on-chain verdict.</p></div>
        <div className={"connection " + connection}><i/>{connectionLabel}</div></div>
      {connection === "offline" && <p role="alert" className="warning">Live data unavailable. Start <code>pnpm run dashboard:local</code>. {state ? "Showing the last received block." : ""}</p>}
      <div className="desk">
        <section className="console" aria-labelledby="run-title">
          <h2 id="run-title">Run a local request</h2>
          <p>Compare a control purchase with three guardrail simulations.</p>
          <div className="actions">{(Object.keys(scenarios) as ScenarioName[]).map(name =>
            <button key={name} type="button" className={name === "normal" ? "control" : ""} disabled={!!busy || connection !== "live"}
              onClick={() => void run(name)} aria-label={scenarios[name]}>
              <span>{scenarios[name]}</span><small>{hints[name]}</small>
            </button>)}</div>
          <p className="run-status" role="status">{busy ? "Running " + scenarios[busy] + "…" : notice || "Each proof or text simulation has its own provider and buyer."}</p>
        </section>
        <aside className="chain" aria-label="Local chain">
          <span className="chain-label">Anvil block</span><strong>{state ? "#" + state.block : "—"}</strong>
          <dl><div><dt>Chain ID</dt><dd>{state?.chainId ?? "—"}</dd></div>
            <div><dt>Registered agents</dt><dd>{state?.agents.length ?? "—"}</dd></div>
            <div><dt>Decisions in log</dt><dd>{rows?.length ?? "—"}</dd></div></dl>
        </aside>
      </div>
      <section id="activity" className="section"><div className="section-title"><h2>Decision log</h2><span>Latest 100 requests</span></div>
        <div className="log">{rows?.length ? rows.map(row => <Receipt key={row.id} row={row}
          refresh={() => { setNotice(""); refresh(value => value + 1); }}/>) :
          <p className="empty">{state ? "Run a local request to inspect its rule, HTTP exchange and receipts." : "Waiting for the local decision log."}</p>}</div>
      </section>
      <section id="agents" className="section"><div className="section-title"><h2>Agent registry</h2><span>ERC-8004 · {state ? "block " + state.block : "awaiting block"}</span></div>
        <div className="table-wrap"><table><thead><tr><th>Agent</th><th>Registered URI</th><th>Payment wallet</th><th>Reviews</th><th>Reputation</th></tr></thead>
          <tbody>{state?.agents.map(agent => <tr key={agent.id}><td>#{agent.id}</td><td>{agent.uri}</td><td className="wallet">{agent.wallet}</td><td>{agent.reviews}</td><td>{agent.score === null ? "Unrated" : agent.score + " / 100"}</td></tr>)}</tbody>
        </table></div>{!state?.agents.length && <p className="empty">{state ? "No registrations at this block." : "Waiting for registry events."}</p>}
      </section>
      <section id="benchmarks" className="section"><div className="section-title"><h2>CPU benchmarks</h2><span>AMD Ryzen 9 7945HX · WSL2</span></div>
        <Suspense fallback={<p>Loading measurements…</p>}><Benchmarks/></Suspense>
      </section>
    </main>
  </>;
}
createRoot(document.getElementById("root")!).render(<App/>);
