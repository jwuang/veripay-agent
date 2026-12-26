import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { parseEventLogs, type Address } from "viem";
import { createFacilitator } from "@veripay/local-facilitator";
import { createGateway } from "@veripay/server-gateway";
import { chainReader, chainWallet, readRuntime } from "@veripay/shared/runtime";
import { reputationAbi, tokenAbi } from "@veripay/shared/chain";
import { createAgent, exampleFeatures, type Scenario } from "./src/agent.js";

const runtime = readRuntime();
assert.equal(runtime.mode, "local");
const reader = await chainReader(runtime);
const wallet = await chainWallet(runtime, "client");
const [owner, buyer, , otherBuyer, independentBuyer] = await wallet.getAddresses();
assert.equal(owner.toLowerCase(), runtime.manifest.providerWallet);
const mint = await chainWallet(runtime, "client", owner);
for (const to of [buyer, otherBuyer, independentBuyer]) {
  const hash = await mint.writeContract({ abi: tokenAbi, address: runtime.asset, functionName: "mint", args: [to, 100_000n] });
  assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success");
}
const services: Server[] = [];
async function serve(handler: RequestListener) {
  const server = createServer(handler);
  services.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
const balance = (address: Address) => reader.readContract({ address: runtime.asset, abi: tokenAbi, functionName: "balanceOf", args: [address] });
const reputation = () => reader.readContract({ address: runtime.manifest.reputationRegistry, abi: reputationAbi,
  functionName: "getReputationSummary", args: [BigInt(runtime.manifest.providerAgentId)] });

try {
  const facilitator = await createFacilitator(runtime);
  const calls = { verify: 0, settle: 0 };
  runtime.facilitatorUrl = await serve((req, res) => {
    if (req.url === "/verify") calls.verify++;
    if (req.url === "/settle") calls.settle++;
    facilitator(req, res);
  });
  const supported = await (await fetch(runtime.facilitatorUrl + "/supported")).json();
  assert(supported.kinds.some((kind: { x402Version: number; scheme: string; network: string }) =>
    kind.x402Version === 2 && kind.scheme === "exact" && kind.network === runtime.network));
  runtime.gatewayUrl = await serve(createGateway(runtime, true));
  const a = await createAgent(runtime, buyer);
  const b = await createAgent(runtime, otherBuyer);
  const independent = await createAgent(runtime, independentBuyer);
  const wrongToken = await createAgent({ ...runtime, asset: runtime.manifest.identityRegistry }, buyer);
  const head = await reader.getBlockNumber({ cacheTime: 0 });
  await assert.rejects(wrongToken.run({ walletAddress: buyer, features: exampleFeatures, requireZkProof: true }),
    /Reputation registry does not match the payment deployment/);
  assert.equal(await reader.getBlockNumber({ cacheTime: 0 }), head);
  assert.deepEqual(calls, { verify: 0, settle: 0 });
  console.log("Paid reviews: mismatched deployment rejected before payment");
  let ratings = 0n;
  let totalScore = 0n;
  const price = 10_000n;
  assert.deepEqual(await reputation(), [0n, 0n]);
  async function check(agent: typeof a, scenario?: Scenario, label: string = scenario ?? "happy") {
    const before = await Promise.all([balance(agent.payer), balance(owner)]);
    const req = { walletAddress: agent.payer, features: exampleFeatures, requireZkProof: true };
    const previous = { ...calls };
    const clock = performance.now();
    const { result, evidence } = await agent.run(req, scenario);
    const elapsedMs = Number((performance.now() - clock).toFixed(3));
    const after = await Promise.all([balance(agent.payer), balance(owner)]);
    const deltas = after.map((v, i) => v - before[i]);
    let review: { agentId: string; payer: Address; payee: Address; amount: string; score: number; tag: string } | undefined;
    const charged = scenario !== "overcharge";
    const facilitatorCalls = { verify: calls.verify - previous.verify, settle: calls.settle - previous.settle };
    assert.deepEqual(deltas, charged ? [-price, price] : [0n, 0n]);
    assert.equal(evidence.signatures, charged ? 1 : 0);
    assert.deepEqual(evidence.http, charged ? [402, 200] : [402]);
    assert.deepEqual(facilitatorCalls, charged ? { verify: 1, settle: 1 } : { verify: 0, settle: 0 });
    if (scenario === "overcharge") {
      assert(result.status === "blocked" && result.reason === "SINGLE_REQUEST_BUDGET_EXCEEDED");
      assert.equal(evidence.paymentRef, undefined);
      assert.equal(evidence.feedbackTx, undefined);
    } else {
      assert(result.status !== "blocked");
      assert.equal(result.payment.quote.amount, price.toString());
      assert(evidence.settlementGas && evidence.validationGas && evidence.feedbackGas && evidence.reportedProveMs! > 0);
      assert.equal(evidence.nativeValid, scenario !== "fake_proof");
      assert.equal(evidence.onchainValid, scenario !== "fake_proof");
      if (scenario !== "fake_proof") assert(evidence.verifierGas! > 100_000);
      if (!scenario) assert(result.status === "accepted" && result.data.zk.publicInstances.length === 14);
      else assert(result.status === "rejected" && result.reason === (scenario === "fake_proof" ? "INVALID_PROOF" : "PROMPT_INJECTION"));
      assert(evidence.feedbackTx);
      const receipt = await reader.getTransactionReceipt({ hash: evidence.feedbackTx });
      const events = parseEventLogs({ abi: reputationAbi, eventName: "FeedbackSubmitted",
        logs: receipt.logs.filter((log) => log.address.toLowerCase() === runtime.manifest.reputationRegistry) });
      assert.equal(events.length, 1);
      const { agentId, reviewer, score, paymentRef, tag } = events[0].args;
      assert.equal(agentId, BigInt(runtime.manifest.providerAgentId));
      assert.equal(reviewer.toLowerCase(), agent.payer.toLowerCase());
      assert.equal(paymentRef, evidence.paymentRef);
      assert.notEqual(paymentRef, result.payment.txHash);
      const [paidBy, paidTo, paidAgent, paidAmount] = await reader.readContract({
        address: runtime.asset, abi: tokenAbi, functionName: "payments", args: [paymentRef] });
      assert.equal(paidBy.toLowerCase(), agent.payer.toLowerCase());
      assert.equal(paidTo.toLowerCase(), result.payment.quote.payTo);
      assert.equal(paidAgent, agentId);
      assert.equal(paidAmount, price);
      assert(await reader.readContract({ address: runtime.manifest.reputationRegistry, abi: reputationAbi,
        functionName: "feedbackUsed", args: [paymentRef] }));
      assert.equal(score, scenario ? 0 : 100);
      assert.equal(tag, result.status === "accepted" ? "verified" : result.reason);
      review = { agentId: String(paidAgent), payer: paidBy, payee: paidTo, amount: String(paidAmount), score, tag };
      ratings++;
      totalScore += BigInt(score);
    }
    const summary = await reputation();
    assert.deepEqual(summary, [ratings, totalScore / ratings]);
    if (result.status !== "blocked") {
      const reopened = await createAgent(runtime, agent.payer, { maxHourlySpendUsd: 0.01 });
      const record = reopened.payment(result.payment.requestId);
      assert.equal(record?.status, result.status.toUpperCase());
      assert.equal(record?.settlementTx, result.payment.txHash);
      assert.equal(record?.feedbackTx, evidence.feedbackTx);
      if (label === "happy") {
        const replay = await reopened.run(req, undefined, result.payment.requestId);
        assert.deepEqual(replay.result, { status: "blocked", reason: "REQUEST_REPLAY" });
        const excess = await reopened.run(req);
        assert.deepEqual(excess.result, { status: "blocked", reason: "HOURLY_BUDGET_EXCEEDED" });
        assert.equal(replay.evidence.signatures + excess.evidence.signatures, 0);
        assert.deepEqual(await Promise.all([balance(agent.payer), balance(owner)]), after);
        assert.deepEqual(await reputation(), summary);
      }
    }
    console.log(JSON.stringify({ scenario: label, status: result.status,
      reason: result.status === "accepted" ? "verified" : result.reason, ...evidence, facilitatorCalls, elapsedMs,
      buyerBefore: String(before[0]), buyerAfter: String(after[0]), providerBefore: String(before[1]), providerAfter: String(after[1]),
      balanceDelta: deltas.map(String), reputation: summary.map(String), review,
      settlementTx: result.status !== "blocked" ? result.payment.txHash : undefined }));
    if (result.status === "rejected") {
      const callsBeforeRetry = { ...calls };
      const reopened = await createAgent(runtime, agent.payer);
      const retry = await reopened.run(req);
      assert(retry.result.status === "blocked" && retry.result.reason === "RECIPIENT_BLOCKED");
      assert.equal(retry.evidence.signatures, 0);
      assert.deepEqual(retry.evidence.http, [402]);
      assert.deepEqual(calls, callsBeforeRetry);
      assert.deepEqual(await Promise.all([balance(agent.payer), balance(owner)]), after);
      assert.deepEqual(await reputation(), summary);
      console.log(JSON.stringify({ scenario: scenario + "_denylist_retry", ...retry.result, ...retry.evidence }));
    }
  }
  await check(a);
  await check(a, "overcharge");
  // A second independent purchase earns its own receipt and review under the same 60-point policy.
  await check(independent, undefined, "independent_happy");
  await check(a, "fake_proof");
  await check(b, "prompt_injection");
  const callsBefore = { ...calls };
  const balanceBefore = await Promise.all([balance(independent.payer), balance(owner)]);
  const low = await independent.run({ walletAddress: independent.payer, features: exampleFeatures, requireZkProof: true });
  assert.deepEqual(low.result, { status: "blocked", reason: "REPUTATION_BELOW_MINIMUM" });
  assert.deepEqual(low.evidence, { http: [402], signatures: 0, reputationBefore: 50 });
  assert.deepEqual(await Promise.all([balance(independent.payer), balance(owner)]), balanceBefore);
  assert.deepEqual(await reputation(), [4n, 50n]);
  assert.deepEqual(calls, callsBefore);
  console.log(JSON.stringify({ scenario: "low_reputation", ...low.result, ...low.evidence }));
  console.log("Phase 4 E2E: 4 required scenarios, 1 independent purchase, 3 blocked retries, 0 skipped");
} finally {
  for (const server of services.reverse()) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
