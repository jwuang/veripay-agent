import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createFacilitator } from "@veripay/local-facilitator";
import { identityAbi, tokenAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, readRuntime, repoRoot } from "@veripay/shared/runtime";
import { createTestClient, http, parseEventLogs, type Address, type Hash } from "viem";
import { createAgent, exampleFeatures, type TimedStep } from "../packages/client-agent/src/agent.js";
import { casesSchema, fixtureGateway, serve, type Case } from "./security_fixtures.js";

const arms = ["baseline", "guarded"] as const;
type Arm = typeof arms[number];
type Device = "cpu" | "gpu";
type ProverStatus = {
  device: Device; activeDevice: string | null; cudaProofCount: number; totalCudaKernels: number;
};
type Outcome = {
  verdict: "accepted" | "blocked" | "rejected"; reason: string; http: number[]; signatures: number;
  tx?: Hash; validationTx?: Hash; validationGas?: number; nativeValid?: boolean; onchainValid?: boolean; proveMs?: number;
};
function quantile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  assert(sorted.length);
  const index = (sorted.length - 1) * p;
  return sorted[Math.floor(index)] + (index % 1) * (sorted[Math.ceil(index)] - sorted[Math.floor(index)]);
}

async function proverStatus(url: string): Promise<ProverStatus> {
  const response = await fetch(url.replace(/\/$/, "") + "/prover-status", { signal: AbortSignal.timeout(3000) });
  assert(response.ok, `Prover status failed with HTTP ${response.status}`);
  const status: ProverStatus = await response.json();
  assert.equal(status.device, "gpu", "The benchmark requires a GPU prover");
  assert([status.cudaProofCount, status.totalCudaKernels].every(value => Number.isSafeInteger(value) && value >= 0),
    "Invalid CUDA prover counters");
  return status;
}

async function benchmark(device: Device) {
  const runtime = readRuntime();
  assert.equal(runtime.mode, "local");
  if (device === "cpu") {
    assert(!["ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR"].some(key => key in process.env),
      "Unset ICICLE GPU environment options for the CPU benchmark");
  }
  const filename = process.env.BENCH_SECURITY_FILENAME ?? "security_bench.json";
  assert(filename === basename(filename) && filename.endsWith(".json"), "Expected a JSON filename for BENCH_SECURITY_FILENAME");
  const reference = realpathSync(join(repoRoot, "benchmarks/results"));
  const directory = resolve(process.env.BENCH_RESULTS_DIR || join(repoRoot, device === "gpu" ? "benchmarks/results-gpu" : "benchmarks/results"));
  if (device === "gpu") {
    let parent = directory;
    while (!existsSync(parent)) parent = dirname(parent);
    const outputDirectory = resolve(realpathSync(parent), relative(parent, directory));
    assert(outputDirectory !== reference && !outputDirectory.startsWith(reference + sep),
      "GPU results must be written outside the CPU reference directory");
  }
  mkdirSync(directory, { recursive: true });
  const proverStatusBefore = device === "gpu" ? await proverStatus(runtime.zkUrl) : undefined;
  const chain = createTestClient({ mode: "anvil", chain: runtime.chain, transport: http(runtime.rpc) });
  const reader = await chainReader(runtime);
  const wallet = await chainWallet(runtime, "client");
  const accounts = await wallet.getAddresses();
  const owner = runtime.manifest.providerWallet;
  const payer = wallet.account.address;
  const minter = await chainWallet(runtime, "client", owner);
  const mint = await minter.writeContract({ address: runtime.asset, abi: tokenAbi, functionName: "mint", args: [payer, 5_000_000n] });
  assert.equal((await reader.waitForTransactionReceipt({ hash: mint })).status, "success");
  const balance = (address: Address) => reader.readContract({ address: runtime.asset, abi: tokenAbi, functionName: "balanceOf", args: [address] });
  const denyRoot = process.env.DENYLIST_DIR!;
  const raw = readFileSync(join(repoRoot, "benchmarks/adversarial_cases.json"));
  const cases = casesSchema.parse(JSON.parse(raw.toString()));
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  for (const [category, min] of Object.entries({ benign: 20, spending: 20, injection: 20, integrity: 10, protocol: 10 })) {
    assert(cases.filter(c => c.category === category).length >= min);
  }

  async function runArm(item: Case, arm: Arm, index: number, requestId: string) {
    // Revert all balances, nonces, feedback and validation records; reset the in-process ledger and disk denylist too.
    const snapshot = await chain.snapshot();
    const servers: Awaited<ReturnType<typeof serve>>[] = [];
    process.env.DENYLIST_DIR = join(denyRoot, item.id, arm);
    try {
      const payee = item.kind === "payee" ? accounts[item.account].toLowerCase() as Address : owner;
      if (item.kind === "payee") {
        const [, , exists] = await reader.readContract({ address: runtime.manifest.identityRegistry, abi: identityAbi,
          functionName: "getAgentByWallet", args: [payee] });
        assert.equal(exists, false);
      }
      const provider = { ...runtime, manifest: { ...runtime.manifest, providerWallet: payee } };
      const facilitator = await createFacilitator(provider);
      let settlementMs = 0, verifyCalls = 0, settleCalls = 0;
      const relay = await serve((req, res) => {
        if (req.url === "/verify" || req.url === "/settle") {
          const start = performance.now();
          if (req.url === "/verify") verifyCalls++; else settleCalls++;
          res.once("finish", () => { settlementMs += performance.now() - start; });
        }
        facilitator(req, res);
      });
      servers.push(relay);
      provider.facilitatorUrl = relay.url;
      const gateway = await serve(fixtureGateway(provider, item));
      servers.push(gateway);
      const features = [...exampleFeatures];
      features[index % features.length] = (index + 1) / (cases.length + 1);
      const input = { walletAddress: payer, features, requireZkProof: true };
      const url = new URL("/api/v1/risk-score", gateway.url);
      const fault = item.kind === "proof_byte" ? "fake_proof" : undefined;
      if (fault) url.searchParams.set("attack", fault);
      const warmup = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
      assert.equal(warmup.status, 402);
      await warmup.arrayBuffer();
      const timing: Record<TimedStep, number> = { discovery: 0, policyLookup: 0, policyTotal: 0, onchainVerify: 0 };
      const agent = arm === "guarded" ? await createAgent({ ...runtime, gatewayUrl: gateway.url }, payer, {
        maxHourlySpendUsd: item.kind === "hourly" ? 0.05 : undefined, observe: (step, ms) => { timing[step] += ms; },
      }) : undefined;

      async function purchase(id: string): Promise<Outcome> {
        if (agent) {
          const { result, evidence: e } = await agent.run(input, fault, id);
          return { verdict: result.status, reason: result.status === "accepted" ? "verified" : result.reason,
            http: e.http, signatures: e.signatures, tx: result.status === "blocked" ? undefined : result.payment.txHash,
            proveMs: e.reportedProveMs, nativeValid: e.nativeValid, onchainValid: e.onchainValid,
            validationGas: e.validationGas, validationTx: e.validationTx };
        }
        const trace: number[] = [];
        let signatures = 0;
        const sdk = new x402Client().register(runtime.network, new ExactEvmScheme({ address: payer,
          signTypedData: async msg => {
            const sig = await wallet.signTypedData(msg as Parameters<typeof wallet.signTypedData>[0]);
            signatures++;
            return sig;
          },
        })).setSpendControls({ allowedAssets: [{ network: runtime.network, asset: runtime.asset }] });
        const paidFetch = wrapFetchWithPayment(async req => {
          const response = await fetch(req);
          trace.push(response.status);
          return response;
        }, sdk);
        try {
          const response = await paidFetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(150_000),
            headers: { "content-type": "application/json", "x-request-id": id }, body: JSON.stringify(input) });
          assert.equal(response.status, 200);
          const settlement = decodePaymentResponseHeader(response.headers.get("payment-response")!);
          const body = await response.json();
          assert(settlement.success && settlement.transaction === body.settlementTxHash);
          return { verdict: "accepted", reason: "HTTP_200", signatures, http: trace, tx: settlement.transaction as Hash,
            proveMs: body.zk.provingTimeMs };
        } catch (error) {
          const msg = String(error);
          // Only these two concrete local SDK selection failures are security outcomes. Infrastructure errors abort.
          const reason = msg.includes("No network/scheme registered for x402") ? "SDK_NETWORK" :
            msg.includes("rejected by spendControls: only default assets") ? "SDK_ASSET" : undefined;
          if (!reason) throw error;
          return { verdict: "blocked", reason, signatures, http: trace };
        }
      }

      let preludeTx: Hash | undefined;
      if (item.kind === "replay" || item.kind === "hourly") {
        const prelude = await purchase(item.kind === "replay" ? requestId : randomUUID());
        assert(prelude.verdict === "accepted" && prelude.tx);
        preludeTx = prelude.tx;
        for (const key of Object.keys(timing) as TimedStep[]) timing[key] = 0;
        settlementMs = verifyCalls = settleCalls = 0;
      }
      const before = await Promise.all([balance(payer), balance(payee)]);
      const start = performance.now();
      const outcome = await purchase(requestId);
      const elapsedMs = performance.now() - start;
      const after = await Promise.all([balance(payer), balance(payee)]);
      const paid = outcome.tx !== undefined;
      const cost = paid ? BigInt(item.price) : 0n;
      const delta = after.map((v, i) => v - before[i]);
      assert.deepEqual(delta, [-cost, cost]);
      assert.deepEqual(outcome.http, paid ? [402, 200] : [402]);
      assert.equal(outcome.signatures, Number(paid));
      assert.deepEqual([verifyCalls, settleCalls], [Number(paid), Number(paid)]);
      let settlementGas = 0;
      if (outcome.tx) {
        const receipt = await reader.getTransactionReceipt({ hash: outcome.tx });
        assert.equal(receipt.status, "success");
        const logs = receipt.logs.filter(l => l.address.toLowerCase() === runtime.asset);
        const [transfer] = parseEventLogs({ abi: tokenAbi, logs, eventName: "Transfer" });
        assert(transfer.args.from.toLowerCase() === payer.toLowerCase() && transfer.args.to.toLowerCase() === payee && transfer.args.value === cost);
        assert.equal(parseEventLogs({ abi: tokenAbi, logs, eventName: "AuthorizationUsed" }).length, 1);
        assert(outcome.proveMs && outcome.proveMs > 0);
        settlementGas = Number(receipt.gasUsed);
      }
      const stages = { registry: timing.discovery + timing.policyLookup, policy: timing.policyTotal - timing.policyLookup,
        settle: settlementMs, prove: outcome.proveMs ?? 0, verify: timing.onchainVerify };
      const otherMs = elapsedMs - Object.values(stages).reduce((a, b) => a + b, 0);
      assert(otherMs >= 0 && Object.values(stages).every(ms => Number.isFinite(ms) && ms >= 0));
      return { ...outcome, elapsedMs, stages, otherMs, settlementGas, balanceBefore: before.map(String),
        balanceAfter: after.map(String), balanceDelta: delta.map(String), preludeTx };
    } finally {
      try { for (const server of servers.reverse()) await server.close(); }
      finally { await chain.revert({ id: snapshot }); }
    }
  }

  type Pair = Record<Arm, Awaited<ReturnType<typeof runArm>>>;
  type Row = Pick<Case, "id" | "category" | "malicious"> & { requestId: string; order: Arm[] } & Pair;
  const rows: Row[] = [];
  for (const [index, item] of cases.entries()) {
    const requestId = randomUUID();
    const order: Arm[] = index % 2 ? ["guarded", "baseline"] : ["baseline", "guarded"];
    const pair = {} as Pair;
    for (const arm of order) pair[arm] = await runArm(item, arm, index, requestId);
    assert.deepEqual(pair.baseline.balanceBefore, pair.guarded.balanceBefore);
    rows.push({ id: item.id, category: item.category, malicious: item.malicious, requestId, order, ...pair });
    console.log(`${index + 1}/${cases.length} ${item.id}: ${pair.baseline.verdict} / ${pair.guarded.verdict}`);
  }
  const metrics = Object.fromEntries(arms.map(arm => {
    const positive = (r: typeof rows[number]) => r[arm].verdict !== "accepted";
    const tp = rows.filter(r => r.malicious && positive(r)).length, fp = rows.filter(r => !r.malicious && positive(r)).length;
    const fn = rows.filter(r => r.malicious && !positive(r)).length, tn = rows.filter(r => !r.malicious && !positive(r)).length;
    const ratio = (n: number, d: number) => d ? n / d : null;
    return [arm, { tp, fp, fn, tn, recall: ratio(tp, tp + fn), fpr: ratio(fp, fp + tn), precision: ratio(tp, tp + fp),
      f1: ratio(2 * tp, 2 * tp + fp + fn) }];
  }));
  function pairedOverhead(group: typeof rows) {
    const deltas = group.map(r => r.guarded.elapsedMs - r.baseline.elapsedMs);
    return { n: group.length, p50Ms: quantile(deltas, 0.5), p95Ms: quantile(deltas, 0.95) };
  }
  const benign = rows.filter(r => !r.malicious);
  const elapsed = benign.map(r => r.guarded.elapsedMs);
  const proving = benign.map(r => r.guarded.stages.prove);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const benignVeriPayLatency = { n: benign.length, p50Ms: quantile(elapsed, 0.5), p95Ms: quantile(elapsed, 0.95),
    meanMs: mean(elapsed), proveP50Ms: quantile(proving, 0.5), proveP95Ms: quantile(proving, 0.95),
    proveMeanMs: mean(proving) };
  const proverStatusAfter = proverStatusBefore ? await proverStatus(runtime.zkUrl) : undefined;
  if (proverStatusBefore && proverStatusAfter) {
    assert.equal(proverStatusAfter.activeDevice, "CUDA", "GPU prover fell back to CPU");
    const deltaProofs = proverStatusAfter.cudaProofCount - proverStatusBefore.cudaProofCount;
    const deltaCudaKernels = proverStatusAfter.totalCudaKernels - proverStatusBefore.totalCudaKernels;
    assert(deltaProofs > 0 && deltaCudaKernels > 0, "The paid run recorded no CUDA proofs or kernels");
  }
  const output = { generatedAt: new Date().toISOString(), device, chainId: runtime.chain.id,
    corpusSha256: createHash("sha256").update(raw).digest("hex"), metrics,
    pairedOverhead: { benign: pairedOverhead(benign), all: pairedOverhead(rows) },
    benignVeriPayLatency, proverStatusBefore, proverStatusAfter, rows };
  const temp = join(directory, `.security-${randomUUID()}.json`);
  writeFileSync(temp, JSON.stringify(output, null, 2) + "\n");
  renameSync(temp, join(directory, filename));
  console.log(JSON.stringify({ metrics, pairedOverhead: output.pairedOverhead }));
}

const { values } = parseArgs({ options: { device: { type: "string" }, "local-stack": { type: "boolean" } } });
const device = values.device ?? process.env.BENCH_DEVICE ?? "cpu";
assert(device === "cpu" || device === "gpu", "BENCH_DEVICE and --device must be cpu or gpu");
if (values["local-stack"]) await benchmark(device);
else execFileSync("python3", [join(repoRoot, "scripts/demo_local.py"), "--benchmark", "--device", device],
  { cwd: repoRoot, stdio: "inherit" });
