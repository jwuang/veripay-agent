/** Measure reservation work only. No HTTP, wallet signing, proof or chain latency. */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { SpendLedger } from "../packages/guardrail/src/spendLedger.js";

const sizes = [1_000, 5_000, 10_000];
const cap = BigInt(Math.max(...sizes));
const attempts = Array.from({ length: Number(cap) + 1 }, (_, i) => ({
  requestId: "00000000-0000-4000-8000-" + i.toString(16).padStart(12, "0"),
}));

function measure(count: number) {
  // One new micro-USDC reservation per millisecond. Both windows keep the entire batch.
  let now = 0;
  const ledger = new SpendLedger(() => now);
  const start = performance.now();
  for (; now < count; now++) assert.equal(ledger.reserve(attempts[now], 1n, cap, cap), null);
  const elapsed = performance.now() - start;
  assert.equal(ledger.reserve(attempts[count], cap - BigInt(count) + 1n, cap, cap), "HOURLY_BUDGET_EXCEEDED");
  return elapsed;
}

measure(sizes[0]);
for (const count of sizes) {
  const runsMs = Array.from({ length: 5 }, () => measure(count));
  const medianMs = [...runsMs].sort((a, b) => a - b)[Math.floor(runsMs.length / 2)];
  console.log(JSON.stringify({ node: process.version, count, medianMs, runsMs }));
}
