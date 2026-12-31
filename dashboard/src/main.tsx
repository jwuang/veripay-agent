import DecisionTrace, { ScenarioIcon } from "./DecisionTrace";
import PublicPurchase from "./PublicPurchase";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./style.css";
import { escrowScenarios, scenarios, type Decision, type EscrowOrder, type EscrowScenarioName, type ScenarioName, type State } from "./types";

const Benchmarks = lazy(() => import("./Benchmarks"));
const stages = { accepted: "Accepted", blocked: "Blocked before signing", rejected: "Rejected after payment", error: "Incomplete" };
const hints = { normal: "Standard quote", overcharge: "Price limit", fake_proof: "Proof integrity", prompt_injection: "Response firewall" };
const escrowStages = { funded: "Funds locked", unconfirmed: "Unconfirmed", released: "Released", refunded: "Refunded", error: "Incomplete" };
const escrowHints = { valid: "Release on proof", mutated: "Refund on 1-byte flip", unrelated: "Refund on input mismatch", timeout: "Refund after deadline" };
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const units = (micro: string) => (Number(micro) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });
const signedUnits = (micro?: string) => micro === undefined ? "Unknown" : (Number(micro) > 0 ? "+" : "") + units(micro) + " MockUSDC";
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
      <span className="amount">{row.settlementTx && row.amount ? "−" + units(row.amount) + " MockUSDC" : row.status === "blocked" ? "No charge" : "Unconfirmed"}</span>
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
        {row.paymentRef && <><dt>Payment reference</dt><dd>{row.paymentRef}</dd></>}
        {row.feedbackTx && <><dt>Paid review</dt><dd>{row.feedbackTx}</dd></>}
      </dl>
    </div>
  </details>;
}

function EscrowReceipt({ order, disabled, refresh }: { order: EscrowOrder; disabled: boolean; refresh: () => void }) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  async function recover(action: "check" | "refund") {
    setChecking(true);
    try {
      const response = await fetch("/api/escrow/" + order.id + "/" + action, { method: "POST" });
      if (!response.ok) throw new Error();
      const updated: EscrowOrder = await response.json();
      setMessage(updated.status === "funded" ? "Funds remain locked. Request a refund after expiry." :
        updated.status === "unconfirmed" ? "Funding has not been confirmed." : "");
      refresh();
    } catch {
      setMessage("Could not confirm the result. Check the order before retrying.");
    } finally { setChecking(false); }
  }
  const totalGas = (order.approvalGas ?? 0) + (order.fundingGas ?? 0) + (order.resolutionGas ?? 0);
  return <details className={"escrow-receipt " + order.status}>
    <summary>
      <span className="receipt-main">
        <span className="receipt-name">{escrowScenarios[order.scenario]}</span>
        <code>{order.orderId ? order.orderId.slice(0, 14) + "…" : "UNRECORDED"}</code>
      </span>
      <span className="amount">{signedUnits(order.buyerDelta)}</span>
      <span className="outcome">{escrowStages[order.status]}</span>
      <time dateTime={order.time}>{timeFormat.format(new Date(order.time))}</time>
    </summary>
    <div className="receipt-body">
      {(order.status === "funded" || order.status === "unconfirmed") && <div className="recovery">
        <button type="button" disabled={disabled || checking} onClick={() => recover("check")}>Check order</button>
        {order.status === "funded" && <button type="button" disabled={disabled || checking}
          onClick={() => recover("refund")}>Refund expired order</button>}
        <span aria-live="polite">{message || "Checking an order never sends a payment."}</span>
      </div>}
      <dl className="fields">
        {order.deadline && <div><dt>Deadline</dt><dd>{new Date(Number(order.deadline) * 1000).toLocaleString()}</dd></div>}
        <div><dt>Agent</dt><dd>#{order.agentId}</dd></div>
        <div><dt>Amount</dt><dd>{units(order.amount)} MockUSDC</dd></div>
        <div><dt>Buyer / Provider net</dt><dd>{signedUnits(order.buyerDelta)} / {signedUnits(order.providerDelta)}</dd></div>
        <div><dt>Recorded Gas</dt><dd>{totalGas ? format.format(totalGas) : "—"}</dd></div>
        <div><dt>Verifier segment</dt><dd>{order.verifierGas === undefined ? "Not called" : format.format(order.verifierGas) + " Gas"}</dd></div>
        <div><dt>Elapsed</dt><dd>{order.elapsedMs === undefined ? "—" : format.format(order.elapsedMs) + " ms"}</dd></div>
      </dl>
      <dl className="hashes">
        <dt>Request ID</dt><dd>{order.id}</dd>
        {order.orderId && <><dt>Order ID</dt><dd>{order.orderId}</dd></>}
        {order.approvalTx && <><dt>Approval · {format.format(order.approvalGas!)} Gas</dt><dd>{order.approvalTx}</dd></>}
        {order.fundingTx && <><dt>Funding · {format.format(order.fundingGas!)} Gas</dt><dd>{order.fundingTx}</dd></>}
        {order.resolutionTx && <><dt>Resolution · {format.format(order.resolutionGas!)} Gas</dt><dd>{order.resolutionTx}</dd></>}
      </dl>
    </div>
  </details>;
}

function App() {
  const [state, setState] = useState<State>();
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [pending, setPending] = useState<ScenarioName | null>(null);
  const [pendingEscrow, setPendingEscrow] = useState<EscrowScenarioName | null>(null);
  const [notice, setNotice] = useState("");
  const [escrowNotice, setEscrowNotice] = useState("");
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
  async function runEscrow(scenario: EscrowScenarioName) {
    setPendingEscrow(scenario); setEscrowNotice("");
    try {
      const response = await fetch("/api/escrow", { method: "POST", headers: {
        "Content-Type": "application/json", "X-Request-Id": crypto.randomUUID() },
        body: JSON.stringify({ scenario }) });
      if (response.status === 409) throw new Error("Another request is running. Check the decision or escrow log.");
      if (!response.ok && response.status !== 502) throw new Error("Escrow request did not complete.");
      const order: EscrowOrder = await response.json();
      if (!response.ok) {
        setEscrowNotice(order.status === "funded" ? "Funds locked. Open the receipt to check or refund after expiry." :
          "Escrow trial did not complete. Check the order before starting another.");
        return;
      }
      setEscrowNotice(escrowScenarios[scenario] + " · " + escrowStages[order.status] + " · " + signedUnits(order.buyerDelta));
    } catch (error) { setEscrowNotice(error instanceof Error ? error.message : "Local escrow request failed."); }
    finally { refresh(n => n + 1); setPendingEscrow(null); }
  }
  const busy = pending ?? pendingEscrow ?? state?.running ?? state?.runningEscrow;
  const activeLabel = pending ? scenarios[pending]
    : pendingEscrow ? escrowScenarios[pendingEscrow]
    : state?.running ? scenarios[state.running]
    : state?.runningEscrow ? escrowScenarios[state.runningEscrow]
    : undefined;
  const rows = state?.decisions;
  const escrowRows = state?.escrowOrders;
  const connectionLabel = connection === "live" ? "Anvil connected" : connection === "offline" ? "Anvil disconnected" : "Connecting";
  return <>
    <header className="mast"><div className="wrap mast-in">
      <a href="#overview" className="brand" aria-label="VeriPay overview"><i aria-hidden="true"/><b>VeriPay</b></a>
      <nav aria-label="Inspector sections"><a href="#activity">Decisions</a><a href="#escrow">Escrow</a><a href="#agents">Agents</a><a href="#public-purchase">Testnet</a><a href="#benchmarks">Benchmarks</a></nav>
    </div></header>
    <main className="wrap" id="overview">
      <div className="title-line"><div><p className="eyebrow">x402 v2 &nbsp; / &nbsp; EZKL &nbsp; / &nbsp; Halo2</p><h1>Payment inspector</h1><p>Track a credit risk request from quote to payment and proof.</p></div>
        <div className={"connection " + connection}><i/>{connectionLabel}</div></div>
      {connection === "offline" && <p role="alert" className="warning">Live data unavailable. Start <code>pnpm run dashboard:local</code>. {state ? "Showing the last received block." : ""}</p>}
      <div className="desk">
        <section className="console" aria-labelledby="run-title">
          <h2 id="run-title">Run a local request</h2>
          <p>Pay 0.01 MockUSDC for a score or test how the client handles a faulty response.</p>
          <div className="actions">{(Object.keys(scenarios) as ScenarioName[]).map(name =>
            <button key={name} type="button" className={name === "normal" ? "control" : ""} disabled={!!busy || connection !== "live"}
              onClick={() => void run(name)} aria-label={scenarios[name]}>
              <ScenarioIcon name={name}/><span>{scenarios[name]}</span><small>{hints[name]}</small>
            </button>)}</div>
          <p className="run-status" role="status">{activeLabel ? "Running " + activeLabel + "…" : notice || "Each proof or text simulation has its own provider and buyer."}</p>
        </section>
        <aside className="chain" aria-label="Local chain">
          <svg className="chain-art" viewBox="0 0 124 106" fill="none" aria-hidden="true">
            {[0, 22, 44].map(y => <g key={y} transform={`translate(0 ${y})`}>
              <path d="M10 26L62 2l52 24-52 24z" fill="#153b4b" stroke="#67ddc7" strokeWidth="1.4"/>
              <path d="M10 26v8l52 24 52-24v-8L62 50z" fill="#1a5360" stroke="#67ddc7"/>
              <path d="M62 50v8M36 14l52 24M88 14L36 38" stroke="#67ddc7" opacity=".55"/>
            </g>)}
          </svg>
          <span className="chain-label">Anvil block</span><strong>{state ? "#" + state.block : "—"}</strong>
          <dl><div><dt>Chain ID</dt><dd>{state?.chainId ?? "—"}</dd></div>
            <div><dt>Registered agents</dt><dd>{state?.agents.length ?? "—"}</dd></div>
            <div><dt>Decisions in log</dt><dd>{rows?.length ?? "—"}</dd></div></dl>
        </aside>
      </div>
      {rows?.[0] && <DecisionTrace row={rows[0]}/>}
      <section id="activity" className="section"><div className="section-title"><h2>Decision log</h2><span>Latest 100 requests · buyer balance changes</span></div>
        <div className="log">{rows?.length ? rows.map(row => <Receipt key={row.id} row={row}
          refresh={() => { setNotice(""); refresh(value => value + 1); }}/>) :
          <p className="empty">{state ? "Choose Control purchase to see the first payment and its proof." : "Waiting for the local decision log."}</p>}</div>
      </section>
      <section id="escrow" className="section">
        <div className="section-title">
          <h2>Proof-conditioned escrow</h2>
          <span>RiskEscrow · chain {state?.chainId ?? 31337}</span>
        </div>
        <div className="escrow-console">
          <p>Lock 0.01 MockUSDC before inference. A matching proof releases the funds. Invalid, unrelated or expired orders qualify for a refund.</p>
          {state?.escrowAddress && <p className="escrow-meta">Escrow contract: <code>{state.escrowAddress}</code></p>}
          <div className="actions">
            {(Object.keys(escrowScenarios) as EscrowScenarioName[]).map(name =>
              <button key={name} type="button" className={name === "valid" ? "control" : ""} disabled={!!busy || connection !== "live" || !state?.escrowAddress}
                onClick={() => void runEscrow(name)} aria-label={escrowScenarios[name]}>
                <ScenarioIcon name={name}/><span>{escrowScenarios[name]}</span><small>{escrowHints[name]}</small>
              </button>)}
          </div>
          <p className="run-status" role="status">
            {activeLabel ? "Running " + activeLabel + "…" : escrowNotice || (state?.escrowAddress === null ? "RiskEscrow is not deployed on this Anvil run." : "Approve, fund and resolve each order with an independent Anvil receipt.")}
          </p>
        </div>
        <div className="escrow-log">
          {escrowRows?.length ? escrowRows.map(order => <EscrowReceipt key={order.id} order={order}
            disabled={!!busy || connection !== "live"} refresh={() => { setEscrowNotice(""); refresh(n => n + 1); }}/>) :
            <p className="empty">{state ? "Run an escrow scenario to inspect on-chain funding, bound proof checks and refunds." : "Waiting for the local escrow log."}</p>}
        </div>
      </section>
      <section id="agents" className="section"><div className="section-title"><h2>Agent registry</h2><span>ERC-8004 · {state ? "block " + state.block : "awaiting block"}</span></div>
        <div className="table-wrap"><table><thead><tr><th>Agent</th><th>Registered URI</th><th>Payment wallet</th><th>Paid reviews</th><th>Reputation</th></tr></thead>
          <tbody>{state?.agents.map(agent => <tr key={agent.id}><td>#{agent.id}</td><td>{agent.uri}</td><td className="wallet">{agent.wallet}</td><td>{agent.reviews}</td><td>{agent.score === null ? "Unrated" : agent.score + " / 100"}</td></tr>)}</tbody>
        </table></div>{!state?.agents.length && <p className="empty">{state ? "No registrations at this block." : "Waiting for registry events."}</p>}
      </section>
      <PublicPurchase/>
      <section id="benchmarks" className="section"><div className="section-title"><h2>CPU benchmarks</h2><span>AMD Ryzen 9 7945HX · WSL2</span></div>
        <Suspense fallback={<p>Loading measurements…</p>}><Benchmarks/></Suspense>
      </section>
    </main>
  </>;
}
createRoot(document.getElementById("root")!).render(<App/>);
