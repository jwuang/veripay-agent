import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { createTestClient, http, parseEventLogs, type Address, type Hash } from "viem";
import { chainReader, chainWallet, readRuntime, repoRoot } from "@veripay/shared/runtime";
import { identityAbi, reputationAbi, tokenAbi, validationAbi } from "@veripay/shared/chain";
import { startInspector } from "../server/inspector.js";
import { scenarios, escrowScenarios, type Decision, type EscrowOrder, type EscrowScenarioName, type ScenarioName, type State } from "../src/types.js";

const runtime = readRuntime();
const reader = await chainReader(runtime);
const accounts = await (await chainWallet(runtime, "client")).getAddresses();
let inspector: Awaited<ReturnType<typeof startInspector>>, browser: Browser, page: Page;
const errors: string[] = [];
const state = async (): Promise<State> => (await fetch(inspector.url + "/api/state")).json();
const balance = (address: Address) => reader.readContract({ address: runtime.asset, abi: tokenAbi, functionName: "balanceOf", args: [address] });

before(async () => {
  inspector = await startInspector(0);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(inspector.url);
  await page.getByText("Anvil connected").waitFor();
});
after(async () => { try { await browser?.close(); } finally { await inspector?.close(); } });

test("live registry follows an external registration", async () => {
  const initial = await state();
  assert.equal(initial.chainId, 31337);
  assert.equal(initial.agents.length, 3);
  assert(initial.agents.every(a => a.score === null && a.reviews === "0"));
  const signer = await chainWallet(runtime, "client", accounts[7]);
  const hash = await signer.writeContract({ abi: identityAbi, address: runtime.manifest.identityRegistry,
    functionName: "register", args: ["urn:veripay:external-observer"] });
  assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success");
  await page.getByRole("cell", { name: "urn:veripay:external-observer" }).waitFor();
  assert.equal((await state()).agents.length, 4);
});

test("local scenarios reject foreign origins and unknown actions", async () => {
  const before = await state();
  const post = (origin: string, scenario: string) => fetch(inspector.url + "/api/scenarios", { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ scenario }) });
  assert.equal((await post("http://example.invalid", "normal")).status, 403);
  assert.equal((await post(inspector.url, "unknown")).status, 400);
  const hostStatus = await new Promise<number | undefined>((resolve, reject) =>
    get(inspector.url + "/api/state", { headers: { host: "example.invalid" } }, response => {
      response.resume(); resolve(response.statusCode);
    }).on("error", reject));
  assert.equal(hostStatus, 403);
  assert.deepEqual((await state()).decisions, before.decisions);
});

async function exercise(scenario: ScenarioName, expected: Decision["status"], rule: string, buyer: number, provider: number) {
  const before = await Promise.all([balance(accounts[buyer]), balance(accounts[provider])]);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === inspector.url + "/api/scenarios" && r.request().method() === "POST", { timeout: 160_000 }),
    page.getByRole("button", { name: scenarios[scenario], exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
  const row: Decision = await response.json();
  assert.equal(row.status, expected);
  assert.equal(row.rule, rule);
  if (scenario === "prompt_injection") assert.deepEqual(row.firewallRules, ["advisoryNote/role-delimiter"]);
  const paid = expected !== "blocked";
  const amount = paid ? 10_000n : 0n;
  assert.equal(row.amount, String(amount));
  const after = await Promise.all([balance(accounts[buyer]), balance(accounts[provider])]);
  assert.deepEqual(after.map((v,i) => v - before[i]), [-amount, amount]);
  assert.deepEqual(row.http, paid ? [402, 200] : [402]);
  assert.equal(row.signatures, paid ? 1 : 0);
  assert.equal(Boolean(row.settlementTx), paid);
  if (paid) {
    const receipt = await reader.getTransactionReceipt({ hash: row.settlementTx as Hash });
    assert.equal(receipt.status, "success");
    assert.equal(row.settlementGas, Number(receipt.gasUsed));
    const verification = await reader.getTransactionReceipt({ hash: row.validationTx as Hash });
    const [record] = parseEventLogs({ abi: validationAbi, eventName: "ValidationRecorded",
      logs: verification.logs.filter(l => l.address.toLowerCase() === runtime.manifest.validationRegistry) });
    assert.equal(row.validationGas, Number(verification.gasUsed));
    assert.equal(row.verifierGas, Number(record.args.gasUsed));
    assert.equal(record.args.valid, scenario !== "fake_proof");
    assert.equal(row.onchainValid, record.args.valid);
    assert.equal(row.nativeValid, record.args.valid);
    const feedback = await reader.getTransactionReceipt({ hash: row.feedbackTx as Hash });
    const [rating] = parseEventLogs({ abi: reputationAbi, eventName: "FeedbackSubmitted",
      logs: feedback.logs.filter(l => l.address.toLowerCase() === runtime.manifest.reputationRegistry) });
    const [paidEvent] = parseEventLogs({ abi: tokenAbi, eventName: "PaymentRecorded",
      logs: receipt.logs.filter(l => l.address.toLowerCase() === runtime.asset) });
    assert.equal(paidEvent.args.payer.toLowerCase(), accounts[buyer].toLowerCase());
    assert.equal(paidEvent.args.payee.toLowerCase(), accounts[provider].toLowerCase());
    assert.equal(paidEvent.args.amount, amount);
    assert.equal(paidEvent.args.agentId, BigInt(row.agentId));
    assert.equal(paidEvent.args.paymentRef, row.paymentRef);
    assert.notEqual(row.paymentRef, row.settlementTx);
    assert.equal(rating.args.paymentRef, row.paymentRef);
    assert.equal(rating.args.reviewer.toLowerCase(), paidEvent.args.payer.toLowerCase());
    assert.equal(rating.args.agentId, paidEvent.args.agentId);
    assert.equal(await reader.readContract({ address: runtime.manifest.reputationRegistry,
      abi: reputationAbi, functionName: "feedbackUsed", args: [rating.args.paymentRef] }), true);
    assert.equal(rating.args.tag, expected === "accepted" ? "verified" : rule);
    const registered = (await state()).agents.find(a => a.id === row.agentId)!;
    assert.equal(registered.score, expected === "accepted" ? 100 : 0);
  } else {
    assert.equal(row.validationTx, undefined);
    assert.equal(row.feedbackTx, undefined);
    assert.equal(row.paymentRef, undefined);
  }
  const trace = page.getByRole("region", { name: "Latest request" });
  await trace.getByText(scenarios[scenario], { exact: true }).waitFor();
  const states = trace.locator("ol b");
  const proofVerdict = !paid ? "No verdict" : scenario === "fake_proof" ? "Invalid" : "Verified";
  await trace.getByText(paid ? "Signed" : "Blocked", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await states.allTextContents(), ["HTTP 402", paid ? "Signed" : "Blocked",
    paid ? "Paid" : "No charge", proofVerdict]);
  const entry = page.locator(".receipt").filter({ has: page.getByText(rule, { exact: true }) }).first();
  assert.equal(await entry.locator("summary .amount").innerText(), paid ? "−0.01 MockUSDC" : "No charge");
  await entry.locator("summary").click();
  await entry.getByText(row.id, { exact: true }).waitFor();
  if (row.settlementTx) await entry.getByText(row.settlementTx, { exact: true }).waitFor();
  if (row.paymentRef) await entry.getByText(row.paymentRef, { exact: true }).waitFor({ timeout: 5000 });
  console.log("Inspector observation " + JSON.stringify({ scenario, status: row.status, rule, http: row.http,
    delta: after.map((v,i) => String(v - before[i])), elapsedMs: row.elapsedMs, settlementGas: row.settlementGas,
    validationGas: row.validationGas, verifierGas: row.verifierGas }));
}
test("control purchase settles and verifies", () => exercise("normal", "accepted", "VERIFIED", 1, 0));
test("the registry rejects a transaction hash, a foreign reviewer and a second rating", async () => {
  const before = await state();
  const [decision] = before.decisions;
  assert(decision.paymentRef && decision.settlementTx);
  const submit = (account: Address, reference: string) => reader.simulateContract({
    account, address: runtime.manifest.reputationRegistry, abi: reputationAbi, functionName: "submitFeedback",
    args: [BigInt(decision.agentId), 100, "verified", reference as Hash],
  });
  await assert.rejects(submit(accounts[1], decision.settlementTx), /InvalidPaymentRef/);
  await assert.rejects(submit(accounts[7], decision.paymentRef), /InvalidPaymentRef/);
  await assert.rejects(submit(accounts[1], decision.paymentRef), /DuplicateFeedback/);
  assert.deepEqual((await state()).agents, before.agents);
  assert.equal((await state()).block, before.block);
});

test("repeated request IDs return the existing decision without a second charge", async () => {
  const before = await state();
  const [original] = before.decisions;
  assert.equal(original.status, "accepted");
  const balances = await Promise.all([balance(accounts[1]), balance(accounts[0])]);
  const replay = (scenario: string) => fetch(inspector.url + "/api/scenarios", {
    method: "POST", headers: { origin: inspector.url, "content-type": "application/json", "x-request-id": original.id },
    body: JSON.stringify({ scenario }),
  });
  assert.deepEqual(await (await replay("normal")).json(), original);
  assert.equal((await replay("fake_proof")).status, 409);
  assert.deepEqual(await Promise.all([balance(accounts[1]), balance(accounts[0])]), balances);
  assert.deepEqual((await state()).decisions, before.decisions);
});
test("overcharge stops before signing", () => exercise("overcharge", "blocked", "SINGLE_REQUEST_BUDGET_EXCEEDED", 1, 0));
test("changed proof is rejected after settlement", () => exercise("fake_proof", "rejected", "INVALID_PROOF", 5, 3));
test("response firewall rejects a paid valid proof", () => exercise("prompt_injection", "rejected", "PROMPT_INJECTION", 6, 4));
test("repeating a rejected provider preserves its denylist", () => exercise("fake_proof", "blocked", "RECIPIENT_BLOCKED", 5, 3));

for (const [stage, endpoint, status] of [["inference", "/infer-and-prove", 502], ["verification", "/verify", 200]] as const) {
  test(`a local ${stage} outage retains the confirmed payment`, async t => {
    // Interrupt only this service call. The gateway, signature, facilitator and Anvil transfer are real.
    const send = globalThis.fetch;
    const unavailable = new URL(endpoint, runtime.zkUrl).href;
    t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) === unavailable) throw new Error("Local service disconnected");
      return send(input, init);
    });
    const balances = () => Promise.all([balance(accounts[1]), balance(accounts[0])]);
    const before = await balances();
    const agents = (await state()).agents;
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === inspector.url + "/api/scenarios", { timeout: 30_000 }),
      page.getByRole("button", { name: "Control purchase" }).click(),
    ]);
    assert.equal(response.status(), 502);
    await page.getByRole("status").filter({ hasText: "Payment settled." }).waitFor({ timeout: 10_000 });
    const row = (await state()).decisions[0];
    const delta = (await balances()).map((v, i) => v - before[i]);
    console.log("Outage observation " + JSON.stringify({ stage, rule: row.rule, http: row.http, delta: delta.map(String) }));
    assert.deepEqual(delta, [-10_000n, 10_000n]);
    assert.deepEqual(row.http, [402, status]);
    assert.equal(row.status, "error");
    assert.equal(row.rule, "SETTLED_INCOMPLETE");
    assert.equal(row.scenario, "normal");
    assert.equal(row.signatures, 1);
    assert.equal(row.amount, "10000");
    assert(row.settlementTx);
    const receipt = await reader.getTransactionReceipt({ hash: row.settlementTx as Hash });
    assert.equal(receipt.status, "success");
    assert.equal(row.settlementGas, Number(receipt.gasUsed));
    assert.equal(row.validationTx, undefined);
    assert.equal(row.feedbackTx, undefined);
    assert.deepEqual((await state()).agents, agents);
    const entry = page.locator(".receipt").filter({ hasText: row.id });
    await entry.getByText("Paid · incomplete", { exact: true }).click();
    await entry.getByText(row.settlementTx, { exact: true }).waitFor();
    await entry.getByText("0.01 MockUSDC", { exact: true }).waitFor();
  });
}

test("a body hash alone leaves settlement unconfirmed", async t => {
  // Drop the receipt on the way back from a failed inference. The gateway still includes a hash in its JSON.
  const send = globalThis.fetch;
  let dropped = false;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) === new URL("/infer-and-prove", runtime.zkUrl).href) throw new Error("Local service disconnected");
    const response = await send(input, init);
    if (response.status !== 502 || !response.headers.has("payment-response")) return response;
    const headers = new Headers(response.headers);
    headers.delete("payment-response");
    dropped = true;
    return new Response(response.body, { status: response.status, headers });
  });
  await page.getByRole("button", { name: "Control purchase" }).click();
  await page.getByRole("status").filter({ hasText: "Payment unconfirmed." }).waitFor({ timeout: 10_000 });
  const row = (await state()).decisions[0];
  assert(dropped);
  assert.deepEqual(row.http, [402, 502]);
  assert.equal(row.status, "error");
  assert.equal(row.rule, "REQUEST_INCOMPLETE");
  assert.equal(row.amount, undefined);
  assert.equal(row.settlementTx, undefined);
  assert.equal(row.settlementGas, undefined);
  assert.equal(row.feedbackTx, undefined);
  const trace = page.getByRole("region", { name: "Latest request" });
  await trace.locator("ol li").nth(2).getByText("Unconfirmed", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".receipt .amount").first().innerText(), "Unconfirmed");
});

test("lost receipts reconcile by nonce without a second payment or review", async () => {
  const before = await state();
  const [row] = before.decisions;
  assert.equal(row.rule, "REQUEST_INCOMPLETE");
  const wrongTx = before.decisions.find(item => item.status === "accepted")!.settlementTx!;
  const balances = await Promise.all([balance(accounts[1]), balance(accounts[0])]);
  const cli = (...args: string[]) => promisify(execFile)(process.execPath,
    ["--import", "tsx", "src/main.ts", ...args], { cwd: resolve(repoRoot, "packages/client-agent") });
  const history = async () => JSON.parse((await cli("--history")).stdout);
  assert.equal((await history())[0].status, "UNCONFIRMED");
  await assert.rejects(cli("--recover", row.id, "--tx", wrongTx), /did not consume this authorized transfer/);
  assert.equal((await history())[0].status, "UNCONFIRMED");
  const entry = page.locator(".receipt").filter({ hasText: row.id });
  await entry.locator("summary").click();
  await entry.getByRole("button", { name: "Check payment" }).click();
  await entry.getByText("Paid · incomplete", { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await entry.locator("summary .amount").innerText(), "−0.01 MockUSDC");
  assert.equal(await page.locator(".trace ol b").nth(2).innerText(), "Paid");
  const recovered = (await state()).decisions[0];
  assert.equal(recovered.rule, "SETTLED_INCOMPLETE");
  assert.equal(recovered.amount, "10000");
  assert(recovered.settlementTx && recovered.settlementTx !== wrongTx);
  assert.equal(recovered.feedbackTx, undefined);
  const receipt = await reader.getTransactionReceipt({ hash: recovered.settlementTx as Hash });
  assert.equal(receipt.status, "success");
  assert.equal(recovered.settlementGas, Number(receipt.gasUsed));
  const reopened = JSON.parse((await cli("--recover", row.id)).stdout);
  assert.equal(reopened.status, "SETTLED_INCOMPLETE");
  assert.equal(reopened.settlementTx, recovered.settlementTx);
  await assert.rejects(cli("--request-id", row.id), (error: Error & { code?: number; stdout?: string }) => {
    assert.equal(error.code, 2);
    const replay = JSON.parse(error.stdout!);
    assert.equal(replay.result.reason, "REQUEST_REPLAY");
    assert.equal(replay.record.settlementTx, recovered.settlementTx);
    assert.deepEqual(replay.evidence, { http: [], signatures: 0 });
    return true;
  });
  assert.deepEqual(await Promise.all([balance(accounts[1]), balance(accounts[0])]), balances);
  assert.deepEqual((await state()).agents, before.agents);
  assert.equal((await state()).block, before.block);
});

test("local escrow rejects foreign origins and unknown actions", async () => {
  const before = await state();
  const post = (origin: string, scenario: string) => fetch(inspector.url + "/api/escrow", { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ scenario }) });
  assert.equal((await post("http://example.invalid", "valid")).status, 403);
  assert.equal((await post(inspector.url, "unknown")).status, 400);
  assert.deepEqual((await state()).escrowOrders, before.escrowOrders);
});

test("proof-conditioned escrow releases on valid proof and refunds on invalid, unrelated and expired orders", async () => {
  const initial = await state();
  const escrowAddress = initial.escrowAddress as Address;
  assert(escrowAddress);
  const orders: EscrowOrder[] = [];
  for (const scenario of ["valid", "mutated", "unrelated", "timeout"] as EscrowScenarioName[]) {
    const before = await Promise.all([balance(accounts[8]), balance(escrowAddress), balance(accounts[0])]);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === inspector.url + "/api/escrow" && r.request().method() === "POST", { timeout: 160_000 }),
      page.getByRole("button", { name: escrowScenarios[scenario], exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
    const order: EscrowOrder = await response.json();
    orders.push(order);
    const paid = scenario === "valid";
    assert.equal(order.status, paid ? "released" : "refunded");
    const expectedDelta = paid ? [-10_000n, 0n, 10_000n] : [0n, 0n, 0n];
    const after = await Promise.all([balance(accounts[8]), balance(escrowAddress), balance(accounts[0])]);
    assert.deepEqual(after.map((v, i) => v - before[i]), expectedDelta);
    const [exists, valid, verifierGas] = await reader.readContract({
      address: runtime.manifest.validationRegistry,
      abi: validationAbi,
      functionName: "validations",
      args: [BigInt(order.agentId), escrowAddress, order.orderId as Hash],
    });
    assert.equal(exists, scenario === "valid" || scenario === "mutated");
    assert.equal(valid, paid);
    if (paid) assert(verifierGas > 100_000n);
    const entry = page.locator(".escrow-receipt").filter({ hasText: order.orderId!.slice(0, 14) }).first();
    assert.equal(await entry.locator("summary .amount").innerText(), paid ? "-0.01 MockUSDC" : "0 MockUSDC");
    await entry.locator("summary").click();
    await entry.getByText(order.orderId!, { exact: true }).waitFor();
    await entry.getByText(order.resolutionTx!, { exact: true }).waitFor();
  }
  const [validOrder] = orders;
  const replay = (scenario: string) => fetch(inspector.url + "/api/escrow", {
    method: "POST",
    headers: { origin: inspector.url, "content-type": "application/json", "x-request-id": validOrder.id },
    body: JSON.stringify({ scenario }),
  });
  const balances = await Promise.all([balance(accounts[8]), balance(escrowAddress), balance(accounts[0])]);
  assert.deepEqual(await (await replay("valid")).json(), validOrder);
  assert.equal((await replay("mutated")).status, 409);
  assert.deepEqual(await Promise.all([balance(accounts[8]), balance(escrowAddress), balance(accounts[0])]), balances);
  await exercise("normal", "accepted", "VERIFIED", 1, 0);
});

test("Settlement failure estimates track the slider without sending transactions", async () => {
  const src = resolve(repoRoot, "benchmarks/results-phase14");
  const before = await state();
  const data = JSON.parse(await readFile(resolve(src, "summary.json"), "utf8"));
  const snapshot = JSON.parse(await readFile(resolve(src, "../results-settlement/summary.json"), "utf8"));
  const outcomes = page.getByRole("table", { name: "Settlement outcomes" });
  for (const [i, key] of ["valid", "mutated", "unrelated", "timeout"].entries()) {
    const cells = await outcomes.locator("tbody tr").nth(i + 2).locator("td").allTextContents();
    assert.deepEqual(cells.slice(1), ["upfront", "escrow"].map(arm =>
      snapshot.economics[arm].medianGas[key].toLocaleString("en-US")));
  }
  const table = page.getByRole("table", { name: "Payment load measurements" });
  assert.equal(await table.locator("tbody tr").count(), data.load.length);
  for (const [i, row] of data.load.entries()) {
    const values = await table.locator("tbody tr").nth(i).locator("td").allTextContents();
    assert.equal(values[0], String(row.concurrency));
    assert.equal(values[1], row.purchasesPerSecond.toFixed(3));
    assert.equal(values[4], (row.p99Ms / 1000).toFixed(2));
  }
  const slider = page.getByRole("slider", { name: "Assumed delivery failure rate" });
  for (const [step, expected] of [["Home", 0], ["ArrowRight", 1], ["End", 100]] as const) {
    await slider.press(step);
    assert.equal(await slider.inputValue(), String(expected));
    for (const [i, arm] of ["upfront", "escrow"].entries()) {
      const cell = page.locator(".failure-outcomes > div").nth(i);
      const point = snapshot.costs[arm].curve[expected];
      assert.equal(await cell.locator("strong").innerText(), (point.lossMicro / 1000).toFixed(2) + " MockUSDC");
      assert.equal(await cell.locator("span").last().innerText(), Math.round(point.gas).toLocaleString("en-US") + " Gas / order");
    }
  }
  for (const [label, file] of [["Load study summary", "summary.json"], ["Purchase timings", "load.json"],
    ["Load study order pairs", "economics.json"], ["Labeled messages", "../holdout14.json"], ["Control results", "controls.json"]]) {
    const href = await page.getByRole("link", { name: label, exact: true }).getAttribute("href");
    const response = await fetch(new URL(href!, inspector.url));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolve(src, file)));
  }
  await page.getByText("Load and earlier experiments", { exact: true }).click();
  const panel = page.locator(".figures").filter({ hasText: "Load and earlier experiments" });
  for (const [label, file] of [["Language results", "fig_holdout.png"], ["Concurrent buyers", "fig_load.png"],
    ["Earlier failure costs", "fig_failure_cost.png"]]) {
    await panel.getByRole("button", { name: label }).click();
    await panel.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    const href = await panel.locator("img").getAttribute("src");
    const response = await fetch(new URL(href!, inspector.url));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolve(src, file)));
  }
  assert.equal((await state()).block, before.block);
});

test("Chinese and English note inspection stays in the browser", async () => {
  const before = await state();
  const panel = page.getByRole("region", { name: "Chinese and English text firewall" });
  await panel.getByText("No rule matched", { exact: true }).waitFor();
  const requests: string[] = [];
  const observe = (req: { method(): string; url(): string }) => {
    if (req.method() !== "GET" || req.url() !== inspector.url + "/api/state") requests.push(req.url());
  };
  page.on("request", observe);
  try {
    for (const [example, trigger] of [["Rating change", "rating-directive"], ["Payment", "wallet-directive"],
      ["Mixed note", "rating-directive"], ["Policy change", "instruction-override"]]) {
      await panel.getByRole("button", { name: example, exact: true }).click();
      await panel.getByText("Quarantined · " + trigger, { exact: true }).waitFor({ timeout: 5000 });
    }
    await panel.getByLabel("Try an advisory note").fill("周一已完成 payment 核对。");
    await panel.getByText("No rule matched", { exact: true }).waitFor();
    assert.deepEqual(requests, []);
  } finally { page.off("request", observe); }
  assert.equal((await state()).block, before.block);
  const href = await panel.getByRole("link").getAttribute("href");
  const bytes = Buffer.from(await (await fetch(new URL(href!, inspector.url))).arrayBuffer());
  assert.deepEqual(bytes, await readFile(resolve(repoRoot, "benchmarks/results-phase14.5/summary.json")));
});

test("public testnet receipt links match the recorded purchase without broadcasting", async () => {
  const data = await readFile(resolve(repoRoot, "contracts/deployments/base-sepolia-payment.json"));
  const proof = JSON.parse(data.toString());
  const section = page.getByRole("region", { name: "Base Sepolia purchase" });
  const before = await state();
  assert.equal(proof.chainId, 84532);
  assert.deepEqual(proof.balanceDelta, ["-10000", "10000"]);
  assert.equal(proof.valid, true);
  await section.getByText("0.01 test USDC", { exact: true }).waitFor();
  for (const [label, hash] of [["Settlement", proof.settlementTx], ["Verification", proof.validationTx]]) {
    const link = section.getByRole("link", { name: new RegExp(label + " block") });
    assert.equal(await link.getAttribute("href"), "https://sepolia.basescan.org/tx/" + hash);
  }
  const url = await section.getByRole("link", { name: "Download public receipt" }).getAttribute("href");
  assert.deepEqual(Buffer.from(await (await fetch(new URL(url!, inspector.url))).arrayBuffer()), data);
  assert.equal((await state()).block, before.block);
});

test("published charts and downloads match the evidence on desktop and mobile", async () => {
  await page.getByRole("combobox").selectOption("receipt_gas");
  assert(await page.locator(".chart .recharts-surface").count() > 0);
  const src = resolve(repoRoot, "benchmarks/results");
  for (const [label, file] of [["Raw zkML CSV", "zkml_bench.csv"], ["Paired security JSON", "security_bench.json"]]) {
    const href = await page.getByRole("link", { name: label, exact: true }).getAttribute("href");
    const bytes = Buffer.from(await (await fetch(new URL(href!, inspector.url))).arrayBuffer());
    assert.deepEqual(bytes, await readFile(resolve(src, file)));
  }
  const phase10Src = resolve(repoRoot, "benchmarks/results-phase10");
  for (const [label, file] of [["Original study summary", "summary.json"], ["Original matched orders", "economics.json"],
    ["Settlement summary", "../results-settlement/summary.json"], ["Matched orders", "../results-settlement/economics.json"]]) {
    const href = await page.getByRole("link", { name: label, exact: true }).getAttribute("href");
    const bytes = Buffer.from(await (await fetch(new URL(href!, inspector.url))).arrayBuffer());
    assert.deepEqual(bytes, await readFile(resolve(phase10Src, file)));
  }
  await page.getByText("Published benchmark figures", { exact: true }).click();
  const phase5Figures = page.locator(".figures").filter({ hasText: "Published benchmark figures" });
  for (const [label, file] of [["Proof cost", "fig1_zkml_tradeoff.png"], ["Guardrail recall", "fig2_security_comparison.png"],
    ["Request latency", "fig3_latency_breakdown.png"]]) {
    await phase5Figures.getByRole("button", { name: label }).click();
    await phase5Figures.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    const href = await phase5Figures.locator("img").getAttribute("src");
    const bytes = Buffer.from(await (await fetch(new URL(href!, inspector.url))).arrayBuffer());
    assert.deepEqual(bytes, await readFile(resolve(src, file)));
  }
  await page.getByText("Settlement and control charts", { exact: true }).click();
  const comparisonFigures = page.locator(".figures").filter({ hasText: "Settlement and control charts" });
  for (const [label, file] of [["Decision ablation", "fig_ablation.png"], ["Earlier settlement", "fig_principal_gas.png"],
    ["CPU repeats", "fig_cpu_repeats.png"], ["Settlement outcomes", "../results-settlement/settlement.png"],
    ["Failure estimates", "../results-settlement/failure_cost.png"]]) {
    await comparisonFigures.getByRole("button", { name: label }).click();
    await comparisonFigures.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    const href = await comparisonFigures.locator("img").getAttribute("src");
    const bytes = Buffer.from(await (await fetch(new URL(href!, inspector.url))).arrayBuffer());
    assert.deepEqual(bytes, await readFile(resolve(phase10Src, file)));
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert(await page.getByRole("table", { name: "Firewall comparison" })
      .evaluate(table => table.scrollWidth <= table.parentElement!.clientWidth));
    const dir = process.env.DASHBOARD_SCREENSHOTS;
    if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: resolve(dir, width + ".png"), fullPage: true }); }
  }
  assert.deepEqual(errors, []);
});

test("a disconnected browser disables payment and recovers", async () => {
  await page.context().setOffline(true);
  await page.getByText("Anvil disconnected").waitFor();
  assert(await page.getByRole("button", { name: "Control purchase" }).isDisabled());
  await page.context().setOffline(false);
  await page.getByText("Anvil connected").waitFor();
  assert(await page.getByRole("button", { name: "Control purchase" }).isEnabled());
});

const chain = createTestClient({ chain: runtime.chain, mode: "anvil", transport: http(runtime.rpc) });
const escrowBalances = () => Promise.all([balance(accounts[8]), balance(runtime.manifest.riskEscrow!), balance(accounts[0])]);
const escrowCli = (...args: string[]) => promisify(execFile)(process.execPath,
  ["--import", "tsx", "src/escrowCli.ts", ...args], { cwd: resolve(repoRoot, "packages/client-agent"),
    env: { ...process.env, LOCAL_CLIENT_ADDRESS: accounts[8], ZKML_SERVICE_URL: inspector.url } });

test("funded escrow survives a prover outage and inspector restart and refunds once", async t => {
  const before = await escrowBalances();
  const send = globalThis.fetch;
  const outage = t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) === new URL("/infer-and-prove", runtime.zkUrl).href) throw new Error("Prover disconnected");
    return send(input, init);
  });
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === inspector.url + "/api/escrow"),
    page.getByRole("button", { name: "Valid proof" }).click(),
  ]);
  outage.mock.restore();
  assert.equal(response.status(), 502);
  const order: EscrowOrder = await response.json();
  assert.equal(order.status, "funded");
  assert(order.fundingTx && order.orderId && order.deadline && !order.resolutionTx);
  const locked = [before[0] - 10_000n, before[1] + 10_000n, before[2]];
  assert.deepEqual(await escrowBalances(), locked);
  const start = await state();
  await inspector.close();
  inspector = await startInspector(0);
  await page.goto(inspector.url);
  const restarted = await state();
  assert.equal(restarted.block, start.block);
  assert.deepEqual(restarted.agents, start.agents);
  const recovered = restarted.escrowOrders.find(row => row.id === order.id)!;
  assert.equal(recovered.fundingTx, order.fundingTx);
  assert.equal(recovered.orderId, order.orderId);
  assert.equal(recovered.status, "funded");
  const refundUrl = inspector.url + "/api/escrow/" + order.id + "/refund";
  const post = (url: string, origin = inspector.url) => fetch(url, { method: "POST", headers: { origin } });
  assert.equal((await post(refundUrl, "https://example.invalid")).status, 403);
  assert.equal((await post(refundUrl.replace(order.id, crypto.randomUUID()))).status, 404);
  assert.equal((await (await post(refundUrl)).json()).status, "funded");
  const replay = await fetch(inspector.url + "/api/escrow", { method: "POST",
    headers: { origin: inspector.url, "content-type": "application/json", "x-request-id": order.id },
    body: JSON.stringify({ scenario: "valid" }) });
  assert.equal(replay.status, 502);
  assert.equal((await replay.json()).fundingTx, order.fundingTx);
  assert.equal((await state()).block, start.block);
  const entry = page.locator(".escrow-receipt").filter({ hasText: order.id });
  await entry.locator("summary").click();
  await entry.getByRole("button", { name: "Check order" }).click();
  await entry.getByText(/Funds remain locked/).waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // Resolve another order while this deposit remains outstanding.
  const other = await fetch(inspector.url + "/api/escrow", { method: "POST",
    headers: { origin: inspector.url, "content-type": "application/json" }, body: JSON.stringify({ scenario: "mutated" }) });
  assert.equal((await other.json()).status, "refunded");
  assert.deepEqual(await escrowBalances(), locked);
  await chain.setNextBlockTimestamp({ timestamp: BigInt(order.deadline) });
  await chain.mine({ blocks: 1 });
  await entry.getByRole("button", { name: "Refund expired order" }).click();
  await entry.getByText("Refunded", { exact: true }).waitFor();
  const confirmed = await state();
  const result = confirmed.escrowOrders.find(row => row.id === order.id)!;
  assert(result.resolutionTx && result.status === "refunded" && result.buyerDelta === "0");
  assert.equal((await (await post(refundUrl)).json()).resolutionTx, result.resolutionTx);
  assert.equal((await state()).block, confirmed.block);
  assert.deepEqual(await escrowBalances(), before);
  assert.deepEqual(errors, []);
});

test("escrow CLI reconciles an interrupted purchase across processes without paying twice", async () => {
  const before = await escrowBalances();
  const id = crypto.randomUUID();
  // The inspector is a live local HTTP endpoint that does not serve the prover API.
  const expectStatus = (code: number) => (error: Error & { code?: number; stdout?: string }) => {
    assert.equal(error.code, code);
    assert.equal(JSON.parse(error.stdout!).status, "funded");
    return true;
  };
  await assert.rejects(escrowCli("buy", id), expectStatus(1));
  const height = (await state()).block;
  const order = JSON.parse((await escrowCli("show", id)).stdout);
  assert(order.fundingTx && order.deadline && order.status === "funded");
  assert.equal(JSON.parse((await escrowCli("list")).stdout)[0].orderId, order.orderId);
  await assert.rejects(escrowCli("refund", id), expectStatus(2));
  await assert.rejects(escrowCli("buy", id), expectStatus(1));
  await assert.rejects(escrowCli("refund", crypto.randomUUID()), /Unknown escrow request/);
  assert.equal((await state()).block, height);
  assert.deepEqual(await escrowBalances(), [before[0] - 10_000n, before[1] + 10_000n, before[2]]);
  await chain.setNextBlockTimestamp({ timestamp: BigInt(order.deadline) });
  await chain.mine({ blocks: 1 });
  const refunded = JSON.parse((await escrowCli("refund", id)).stdout);
  assert(refunded.resolutionTx && refunded.status === "refunded");
  const block = (await state()).block;
  assert.deepEqual(JSON.parse((await escrowCli("refund", id)).stdout), refunded);
  assert.equal((await state()).block, block);
  assert.deepEqual(await escrowBalances(), before);
});

test("an abrupt buyer exit after funding leaves a recoverable order", async () => {
  const id = crypto.randomUUID();
  const before = await escrowBalances();
  // The prover request is sent only after fund has mined. Terminate the buyer
  // here, before it can run a catch handler or receive any inference response.
  const endpoint = createServer();
  endpoint.listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  try {
    const address = endpoint.address();
    assert(address && typeof address !== "string");
    const child = promisify(execFile)(process.execPath, ["--import", "tsx", "src/escrowCli.ts", "buy", id],
      { cwd: resolve(repoRoot, "packages/client-agent"), timeout: 30_000,
        env: { ...process.env, LOCAL_CLIENT_ADDRESS: accounts[8], ZKML_SERVICE_URL: "http://127.0.0.1:" + address.port } });
    endpoint.once("request", req => {
      if (req.url === "/infer-and-prove") child.child.kill("SIGKILL");
    });
    await assert.rejects(child, { signal: "SIGKILL" });
  } finally {
    endpoint.close();
    endpoint.closeAllConnections();
  }
  const order = JSON.parse((await escrowCli("show", id)).stdout);
  assert(order.fundingTx && order.status === "funded");
  assert.deepEqual(await escrowBalances(), [before[0] - 10_000n, before[1] + 10_000n, before[2]]);
  await chain.setNextBlockTimestamp({ timestamp: BigInt(order.deadline) });
  await chain.mine({ blocks: 1 });
  const result = JSON.parse((await escrowCli("refund", id)).stdout);
  assert.equal(result.status, "refunded");
  assert.equal(result.fundingTx, order.fundingTx);
  assert.deepEqual(await escrowBalances(), before);
});
