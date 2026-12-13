import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestClient, http, type Address } from "viem";
import { tokenAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, readRuntime, repoRoot } from "@veripay/shared/runtime";
import { createFacilitator } from "@veripay/local-facilitator";
import { createAgent, SettledRequestError } from "../packages/client-agent/src/agent.js";
import { escrowCases, price, runEscrowTrial, type EscrowCase } from "../packages/client-agent/src/escrowTrial.js";
import { fixtureGateway, serve, type Case } from "./security_fixtures.js";

const runtime = readRuntime();
const escrow = runtime.manifest.riskEscrow;
assert(runtime.mode === "local" && runtime.chain.id === 31337 && escrow);
const reader = await chainReader(runtime);
assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
const status = await (await fetch(new URL("/prover-status", runtime.zkUrl))).json();
assert.equal(status.activeDevice, "CPU");
const chain = createTestClient({ chain: runtime.chain, mode: "anvil", transport: http(runtime.rpc) });
const buyer = (await chainWallet(runtime, "client")).account.address;
const provider = runtime.manifest.providerWallet;
const minter = await chainWallet(runtime, "client", provider);
const mint = await minter.writeContract({ address: runtime.asset, abi: tokenAbi, functionName: "mint", args: [buyer, 4n * price] });
assert.equal((await reader.waitForTransactionReceipt({ hash: mint })).status, "success");
const balance = (account: Address) => reader.readContract({ address: runtime.asset, abi: tokenAbi, functionName: "balanceOf", args: [account] });
const balances = () => Promise.all([balance(buyer), balance(escrow), balance(provider)]);
const ledger = process.env.VERIPAY_LEDGER_DIR;
const denied = process.env.DENYLIST_DIR;
assert(ledger && denied);
const output = resolve(repoRoot, process.env.PHASE10_DIR || ".cache/phase-10/latest");
const repeats = Number(process.env.ECONOMICS_REPEATS ?? 10);
assert(Number.isSafeInteger(repeats) && repeats >= 1 && repeats <= 256);

async function upfront(scenario: EscrowCase, features: number[], requestId: string) {
  const services: Awaited<ReturnType<typeof serve>>[] = [];
  try {
    const relay = await serve(await createFacilitator(runtime));
    services.push(relay);
    const seller = { ...runtime, facilitatorUrl: relay.url };
    if (scenario === "timeout") {
      const unavailable = await serve((_request, response) => response.writeHead(503).end());
      services.push(unavailable);
      seller.zkUrl = unavailable.url;
    }
    const fields = { id: requestId, price: Number(price), category: "integrity" as const, malicious: scenario !== "valid" };
    const fixture: Case = scenario === "unrelated" ? { ...fields, kind: "other_input", feature: 0 } : { ...fields, kind: "price" };
    const gateway = await serve(fixtureGateway(seller, fixture));
    services.push(gateway);
    const agent = await createAgent({ ...runtime, gatewayUrl: gateway.url }, buyer);
    try {
      const { result, evidence } = await agent.run({ walletAddress: buyer, features, requireZkProof: true },
        scenario === "mutated" ? "fake_proof" : undefined, requestId);
      assert.notEqual(scenario, "timeout");
      assert(result.status !== "blocked");
      assert.equal(result.status, scenario === "valid" ? "accepted" : "rejected");
      if (result.status === "rejected") assert.equal(result.reason, "INVALID_PROOF");
      assert.equal(evidence.nativeValid, scenario === "valid");
      assert.equal(evidence.onchainValid, scenario !== "mutated");
      assert(evidence.feedbackGas && evidence.validationGas && evidence.settlementGas);
      return { status: result.status, settlementTx: result.payment.txHash, ...evidence };
    } catch (error) {
      if (scenario !== "timeout" || !(error instanceof SettledRequestError)) throw error;
      assert.deepEqual(error.evidence.http, [402, 502]);
      return { status: error.code, settlementTx: error.charge.settlementTx, ...error.evidence };
    }
  } finally {
    for (const service of services.reverse()) await service.close();
  }
}

const rows = [];
for (let repeat = 0; repeat < repeats; repeat++) {
  const features = Array.from({ length: 12 }, (_, index) => ((repeat * 29 + index * 17 + 1) % 256) / 256);
  for (const scenario of Object.keys(escrowCases) as EscrowCase[]) {
    const requestId = randomUUID();
    const before = await balances();
    const order = repeat % 2 === 0 ? ["upfront", "escrow"] : ["escrow", "upfront"];
    for (const arm of order) {
      const snapshot = await chain.snapshot();
      process.env.VERIPAY_LEDGER_DIR = join(ledger, requestId, arm);
      process.env.DENYLIST_DIR = join(denied, requestId, arm);
      try {
        assert.deepEqual(await balances(), before);
        const result = arm === "upfront" ? await upfront(scenario, features, requestId)
          : await runEscrowTrial(runtime, scenario, requestId, features, features[0] < 0.5 ? 1 : 0);
        const after = await balances();
        const delta = after.map((value, index) => value - before[index]);
        const net = arm === "upfront" || scenario === "valid" ? price : 0n;
        assert.deepEqual(delta, [-net, 0n, net]);
        rows.push({ repeat, scenario, requestId, features, arm, before: before.map(String), after: after.map(String), result });
      } finally {
        await chain.revert({ id: snapshot });
      }
    }
    console.log(`Matched ${repeat + 1}/${repeats}: ${scenario}`);
  }
}
mkdirSync(output, { recursive: true });
const temporary = join(output, `.${randomUUID()}.json`);
writeFileSync(temporary, JSON.stringify({ generatedAt: new Date().toISOString(), chainId: runtime.chain.id,
  device: status.activeDevice, amount: String(price), repeats, rows }, null, 2) + "\n");
renameSync(temporary, join(output, "economics.json"));
