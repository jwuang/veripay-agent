import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import express from "express";
import { parseEventLogs, zeroAddress, type Address } from "viem";
import { createAgent, escrowPrice, exampleFeatures, openEscrow, runEscrowTrial, SettledRequestError, type Evidence } from "@veripay/client-agent";
import { createFacilitator } from "@veripay/local-facilitator";
import { createGateway } from "@veripay/server-gateway";
import { RequestIdSchema } from "@veripay/shared";
import { identityAbi, reputationAbi, tokenAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, readRuntime, repoRoot, type Runtime } from "@veripay/shared/runtime";
import { escrowScenarios, scenarios, type Decision, type EscrowOrder, type EscrowScenarioName, type ScenarioName, type State } from "../src/types.js";

export async function startInspector(port: number) {
  const runtime = readRuntime();
  if (runtime.mode !== "local") throw new Error("The inspector requires local Anvil");
  const reader = await chainReader(runtime);
  if (!(await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/")) throw new Error("Expected Anvil");
  const accounts = await (await chainWallet(runtime, "client")).getAddresses();
  const owner = await chainWallet(runtime, "client", accounts[0]);
  const servers: Server[] = [];
  async function serve(handler: RequestListener, bindPort = 0) {
    const server = createServer(handler);
    servers.push(server);
    server.listen(bindPort, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  }
  async function close() {
    await Promise.all(servers.filter(s => s.listening).map(s => new Promise<void>(done => {
      s.close(() => done());
      s.closeAllConnections();
    })));
  }

  const decisions: Decision[] = [];
  const journal = runtime.manifest.riskEscrow ? await openEscrow(runtime, accounts[8]) : undefined;
  let escrowOrders: EscrowOrder[] = journal ? await journal.list() : [];
  function trimHistory() {
    escrowOrders = escrowOrders.filter((row, i) => i < 100 || row.status === "funded" || row.status === "unconfirmed");
  }
  trimHistory();
  let running: ScenarioName | null = null;
  let runningEscrow: EscrowScenarioName | null = null;
  let trace: { id: string; http: number[] } | null = null;
  async function mintOnce(buyer: Address) {
    const mints = await reader.getContractEvents({ address: runtime.asset, abi: tokenAbi, eventName: "Transfer",
      args: { from: zeroAddress, to: buyer }, fromBlock: 0n, toBlock: "latest", strict: true });
    if (mints.length) return;
    const fund = await owner.writeContract({ address: runtime.asset, abi: tokenAbi, functionName: "mint",
      args: [buyer, 1_000_000n] });
    if ((await reader.waitForTransactionReceipt({ hash: fund })).status !== "success") throw new Error("Buyer funding failed");
  }
  async function provider(buyer: Address, registration?: { account: Address; uri: string }) {
    const manifest = { ...runtime.manifest };
    if (registration) {
      const [id, uri, exists] = await reader.readContract({ address: manifest.identityRegistry, abi: identityAbi,
        functionName: "getAgentByWallet", args: [registration.account] });
      if (exists) {
        if (uri !== registration.uri) throw new Error("Unexpected local scenario provider");
        manifest.providerAgentId = Number(id);
      } else {
        const signer = await chainWallet(runtime, "client", registration.account);
        const hash = await signer.writeContract({ address: manifest.identityRegistry, abi: identityAbi,
          functionName: "register", args: [registration.uri] });
        const receipt = await reader.waitForTransactionReceipt({ hash });
        const logs = parseEventLogs({ abi: identityAbi, eventName: "Registered",
          logs: receipt.logs.filter(l => l.address.toLowerCase() === manifest.identityRegistry) });
        if (receipt.status !== "success" || logs.length !== 1) throw new Error("Provider registration failed");
        manifest.providerAgentId = Number(logs[0].args.agentId);
      }
      manifest.providerWallet = registration.account.toLowerCase() as Address;
    }
    await mintOnce(buyer);
    const local: Runtime = { ...runtime, manifest };
    local.facilitatorUrl = await serve(await createFacilitator(local));
    const gateway = createGateway(local, true);
    local.gatewayUrl = await serve((req, res) => {
      const current = trace;
      if (current && req.headers["x-request-id"] === current.id) {
        res.once("finish", () => current.http.push(res.statusCode));
      }
      gateway(req, res);
    });
    return { agent: await createAgent(local, buyer), id: String(manifest.providerAgentId) };
  }

  async function snapshot(): Promise<State> {
    const history = [...decisions];
    const blockNumber = (await reader.getBlock()).number;
    const registrations = await reader.getContractEvents({ address: runtime.manifest.identityRegistry,
      abi: identityAbi, eventName: "Registered", strict: true, fromBlock: 0n, toBlock: blockNumber });
    const agents = await Promise.all(registrations.map(async ({ args }) => {
      const [wallet, [reviews, score]] = await Promise.all([
        reader.readContract({ address: runtime.manifest.identityRegistry, abi: identityAbi,
          functionName: "agentWallet", args: [args.agentId], blockNumber }),
        reader.readContract({ address: runtime.manifest.reputationRegistry, abi: reputationAbi,
          functionName: "getReputationSummary", args: [args.agentId], blockNumber }),
      ]);
      return { id: String(args.agentId), uri: args.agentURI, wallet, reviews: String(reviews),
        score: reviews === 0n ? null : Number(score) };
    }));
    return {
      chainId: runtime.chain.id,
      block: String(blockNumber),
      agents,
      decisions: history,
      running,
      escrowAddress: runtime.manifest.riskEscrow ?? null,
      escrowOrders: [...escrowOrders],
      runningEscrow,
    };
  }

  try {
    const control = await provider(accounts[1]);
    const proof = await provider(accounts[5], { account: accounts[3], uri: "urn:veripay:local:proof-check" });
    const text = await provider(accounts[6], { account: accounts[4], uri: "urn:veripay:local:text-check" });
    if (journal) await mintOnce(accounts[8]);
    const routes = { normal: control, overcharge: control, fake_proof: proof, prompt_injection: text };
    const app = express();
    app.disable("x-powered-by");
    app.use((req, res, next) => {
      const host = req.get("host");
      if (!["127.0.0.1", "localhost"].some(h => host === h + ":" + req.socket.localPort) ||
          (req.method === "POST" && req.get("origin") !== "http://" + host)) {
        res.status(403).json({ error: "Local inspector origin required" }); return;
      }
      next();
    });
    app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    app.get("/api/state", async (_req, res) => { res.json(await snapshot()); });
    app.post("/api/decisions/:id/reconcile", async (req, res) => {
      const row = decisions.find(item => item.id === req.params.id);
      if (!row || row.status !== "error") {
        res.status(404).json({ error: "No incomplete request in this session" }); return;
      }
      const { agent } = routes[row.scenario];
      try {
        const record = await agent.recover(row.id);
        if (record.settlementTx) {
          Object.assign(row, { rule: "SETTLED_INCOMPLETE", settlementTx: record.settlementTx,
            settlementGas: record.settlementGas, amount: record.amount });
        }
        res.json(row);
      } catch {
        res.status(502).json({ error: "Cannot confirm this request. No new payment was sent." });
      }
    });
    app.post("/api/scenarios", express.json({ limit: "1kb" }), async (req, res) => {
      const name: unknown = req.body?.scenario;
      if (typeof name !== "string" || !Object.hasOwn(scenarios, name) || Object.keys(req.body).length !== 1) {
        res.status(400).json({ error: "Select one of the four local scenarios" }); return;
      }
      const parsed = RequestIdSchema.safeParse(req.get("x-request-id") ?? randomUUID());
      if (!parsed.success) { res.status(400).json({ error: "Invalid request ID" }); return; }
      const requestId = parsed.data.toLowerCase();
      const previous = decisions.find(row => row.id === requestId);
      if (previous) {
        if (previous.scenario !== name) { res.status(409).json({ error: "Request ID already in use" }); return; }
        res.status(previous.status === "error" ? 502 : 200).json(previous);
        return;
      }
      if (running || runningEscrow) { res.status(409).json({ error: "A request is already running" }); return; }
      running = name as ScenarioName;
      const { agent, id } = routes[running];
      const http: number[] = [];
      trace = { id: requestId, http };
      const started = performance.now();
      const row: Decision = { id: requestId, scenario: running, agentId: id, time: new Date().toISOString(),
        elapsedMs: 0, status: "error", rule: "REQUEST_INCOMPLETE", http };
      let evidence: Readonly<Evidence> | undefined;
      try {
        const outcome = await agent.run({ walletAddress: agent.payer, features: exampleFeatures,
          requireZkProof: true }, running === "normal" ? undefined : running, requestId);
        const { result } = outcome;
        evidence = outcome.evidence;
        row.status = result.status;
        row.rule = result.status === "accepted" ? "VERIFIED" : result.reason;
        row.amount = result.status === "blocked" ? "0" : result.payment.quote.amount;
        if (result.status !== "blocked") row.settlementTx = result.payment.txHash;
      } catch (error) {
        if (error instanceof SettledRequestError) {
          evidence = error.evidence;
          row.rule = error.code;
          row.amount = error.charge.amount;
          row.settlementTx = error.charge.settlementTx;
        }
        console.error("Local request did not complete", requestId, error instanceof Error ? error.name : "Error");
      } finally {
        if (evidence) Object.assign(row, {
          signatures: evidence.signatures, settlementGas: evidence.settlementGas, validationTx: evidence.validationTx,
          validationGas: evidence.validationGas, verifierGas: evidence.verifierGas, nativeValid: evidence.nativeValid,
          onchainValid: evidence.onchainValid, feedbackTx: evidence.feedbackTx, paymentRef: evidence.paymentRef, firewallRules: evidence.firewallRules });
        row.elapsedMs = performance.now() - started;
        decisions.unshift(row);
        if (decisions.length > 100) decisions.pop();
        trace = null;
        running = null;
      }
      res.status(row.status === "error" ? 502 : 200).json(row);
    });
    app.post("/api/escrow/:id/:action", async (req, res) => {
      const { id, action } = req.params;
      const row = escrowOrders.find(order => order.id === id);
      if (!journal || !row || !journal.has(id) || !["check", "refund"].includes(action)) {
        res.status(404).json({ error: "Unknown escrow request or action" }); return;
      }
      if (running || runningEscrow) { res.status(409).json({ error: "A request is already running" }); return; }
      runningEscrow = row.scenario;
      try {
        const result = await (action === "refund" ? journal.refund(id) : journal.inspect(id));
        Object.assign(row, result);
        res.json(row);
      } catch {
        res.status(502).json({ error: "Cannot confirm the escrow state. Check the order again." });
      } finally { runningEscrow = null; }
    });
    app.post("/api/escrow", express.json({ limit: "1kb" }), async (req, res) => {
      if (!journal) {
        res.status(503).json({ error: "RiskEscrow is not deployed on this chain" }); return;
      }
      const name: unknown = req.body?.scenario;
      if (typeof name !== "string" || !Object.hasOwn(escrowScenarios, name) || Object.keys(req.body).length !== 1) {
        res.status(400).json({ error: "Select one of the four escrow scenarios" }); return;
      }
      const parsed = RequestIdSchema.safeParse(req.get("x-request-id") ?? randomUUID());
      if (!parsed.success) { res.status(400).json({ error: "Invalid request ID" }); return; }
      const requestId = parsed.data.toLowerCase();
      const previous = escrowOrders.find(row => row.id === requestId) ??
        (journal.has(requestId) ? await journal.inspect(requestId) : undefined);
      if (previous) {
        if (previous.scenario !== name) { res.status(409).json({ error: "Request ID already in use" }); return; }
        res.status(["released", "refunded"].includes(previous.status) ? 200 : 502).json(previous);
        return;
      }
      if (running || runningEscrow) { res.status(409).json({ error: "A request is already running" }); return; }
      runningEscrow = name as EscrowScenarioName;
      const started = performance.now();
      const order: EscrowOrder = {
        id: requestId,
        scenario: runningEscrow,
        agentId: control.id,
        time: new Date().toISOString(),
        elapsedMs: 0,
        status: "error",
        amount: String(escrowPrice),
      };
      try {
        const outcome = await runEscrowTrial(
          runtime,
          runningEscrow,
          requestId,
          Array(12).fill(0.5),
          0.25,
          { buyer: accounts[8], deadlineOffsetSeconds: runningEscrow === "timeout" ? 3n : 30n },
        );
        order.status = outcome.status;
        order.orderId = outcome.orderId;
        order.buyerDelta = outcome.balanceDelta[0];
        order.providerDelta = outcome.balanceDelta[2];
        order.approvalTx = outcome.approval;
        order.approvalGas = outcome.approvalGas;
        order.fundingTx = outcome.funding;
        order.fundingGas = outcome.fundingGas;
        order.resolutionTx = outcome.resolution;
        order.resolutionGas = outcome.resolutionGas;
        order.verifierGas = outcome.verifierGas;
      } catch (error) {
        try {
          if (journal.has(requestId)) Object.assign(order, await journal.inspect(requestId));
        } catch {
          order.status = "unconfirmed";
        }
        console.error("Local escrow trial did not complete", requestId, error instanceof Error ? error.name : "Error");
      } finally {
        order.elapsedMs = performance.now() - started;
        escrowOrders.unshift(order);
        trimHistory();
        runningEscrow = null;
      }
      res.status(["released", "refunded"].includes(order.status) ? 200 : 502).json(order);
    });
    app.use(express.static(resolve(repoRoot, "dashboard/dist")));
    const url = await serve(app, port);
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}
