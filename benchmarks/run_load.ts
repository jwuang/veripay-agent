/** Closed-loop local x402 purchases. Each lane owns one Anvil account. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { createTestClient, http, type Address } from "viem";
import { createFacilitator } from "@veripay/local-facilitator";
import { createGateway } from "@veripay/server-gateway";
import { tokenAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, readRuntime, repoRoot } from "@veripay/shared/runtime";
import { createAgent } from "../packages/client-agent/src/agent.js";
import { serve } from "./security_fixtures.js";

const runtime = readRuntime();
assert(runtime.mode === "local" && runtime.chain.id === 31337);
const reader = await chainReader(runtime);
assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
// Default Anvil advances at least a second per mined transaction. At three
// receipts per purchase it can outrun the wallet's 120-second authorizations.
const chain = createTestClient({ chain: runtime.chain, mode: "anvil", transport: http(runtime.rpc) });
await chain.setBlockTimestampInterval({ interval: 0 });
let timestamp = (await reader.getBlock()).timestamp;
async function syncTime() {
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (now > timestamp) {
    timestamp = now;
    await chain.setNextBlockTimestamp({ timestamp });
  }
}
const status = await (await fetch(new URL("/prover-status", runtime.zkUrl))).json();
assert.equal(status.activeDevice, "CPU");
const pid = Number(process.env.PROVER_PID);
const hz = Number(process.env.CLK_TCK);
assert(Number.isInteger(pid) && pid > 0 && hz > 0);
function sample() {
  const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
  const rss = readFileSync(`/proc/${pid}/status`, "utf8").match(/^VmRSS:\s+(\d+) kB/m);
  assert(rss);
  return { cpuSeconds: (Number(fields[11]) + Number(fields[12])) / hz, rssKiB: Number(rss[1]) };
}

const owner = await chainWallet(runtime, "client", runtime.manifest.providerWallet);
const accounts = (await owner.getAddresses()).slice(3);
const balance = (address: Address) => reader.readContract({ address: runtime.asset, abi: tokenAbi,
  functionName: "balanceOf", args: [address] });
const price = 10_000n;
const hashes = new Set<string>();
async function measure(concurrency: number, count: number, offset: number) {
  const clients = [];
  for (const address of accounts.splice(0, concurrency)) {
    const hash = await owner.writeContract({ address: runtime.asset, abi: tokenAbi, functionName: "mint",
      args: [address, price * BigInt(count)] });
    assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success");
    clients.push({ address, agent: await createAgent(runtime, address), before: await balance(address) });
  }
  assert.equal(clients.length, concurrency);
  const providerBefore = await balance(owner.account.address);
  const first = sample();
  let peakKiB = first.rssKiB;
  const timer = setInterval(() => { peakKiB = Math.max(peakKiB, sample().rssKiB); }, 100);
  let next = 0;
  const start = performance.now();
  const jobs = clients.map(async ({ address, agent }, lane) => {
    const rows = [];
    while (next < count) {
      const index = next++;
      const features = Array.from({ length: 12 }, (_, k) => ((offset + index) * 37 + k * 17 + 1) % 256 / 256);
      const id = randomUUID();
      const begin = performance.now();
      await syncTime();
      const { result, evidence } = await agent.run({ walletAddress: address, features, requireZkProof: true }, undefined, id);
      const end = performance.now();
      assert(result.status === "accepted" && evidence.nativeValid && evidence.onchainValid);
      assert.deepEqual(evidence.http, [402, 200]);
      assert(evidence.signatures === 1 && evidence.verifierGas! > 100_000 && evidence.reportedProveMs! > 0);
      const tx = [result.payment.txHash, evidence.validationTx, evidence.feedbackTx];
      for (const hash of tx) {
        assert(hash && !hashes.has(hash));
        hashes.add(hash);
      }
      rows.push({ index, lane, id, startMs: begin - start, elapsedMs: end - begin,
        proveMs: evidence.reportedProveMs, verifierGas: evidence.verifierGas, tx });
    }
    return rows;
  });
  const lanes = await Promise.all(jobs).finally(() => clearInterval(timer));
  const wallMs = performance.now() - start;
  const last = sample();
  const rows = lanes.flat().sort((a, b) => a.index - b.index);
  assert.equal(rows.length, count);
  const debits = await Promise.all(clients.map(async ({ address, before }, lane) => {
    const debit = before - await balance(address);
    assert.equal(debit, price * BigInt(lanes[lane].length));
    return Number(debit);
  }));
  const credit = await balance(owner.account.address) - providerBefore;
  assert.equal(credit, price * BigInt(count));
  console.log(`${concurrency} lanes: ${count} verified, ${(1000 * count / wallMs).toFixed(3)} purchases/s`);
  const skewSeconds = Number((await reader.getBlock()).timestamp) - Math.floor(Date.now() / 1000);
  assert(Math.abs(skewSeconds) < 120);
  return { concurrency, count, offset, skewSeconds, wallMs, debits, credit: Number(credit),
    proverCpuSeconds: last.cpuSeconds - first.cpuSeconds, peakKiB: Math.max(peakKiB, last.rssKiB), rows };
}

const directory = resolve(repoRoot, process.env.PHASE14_DIR || ".cache/phase-14/latest");
mkdirSync(directory, { recursive: true });
const relay = await serve(await createFacilitator(runtime));
try {
  runtime.facilitatorUrl = relay.url;
  const gateway = await serve(createGateway(runtime));
  try {
    runtime.gatewayUrl = gateway.url;
    const warmup = await measure(1, 1, 100);
    const rounds = [];
    for (const offset of [0, 50]) {
      const widths = [1, 2, 4, 8, 16];
      for (const width of offset ? widths.reverse() : widths) rounds.push(await measure(width, 50, offset));
    }
    writeFileSync(join(directory, "load.json"), JSON.stringify({ generatedAt: new Date().toISOString(),
      cpu: cpus()[0].model, node: process.version, device: status.activeDevice, ezkl: status.ezklVersion,
      rayonThreads: 4, price: Number(price), sampleMs: 100, warmup, rounds }) + "\n");
  } finally { await gateway.close(); }
} finally { await relay.close(); }
