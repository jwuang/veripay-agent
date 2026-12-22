/** Text classification, independent quote checks and a shared budget race. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { repoRoot } from "@veripay/shared/runtime";
import { PolicyEngine, PromptFirewall, SqliteLedger } from "../packages/guardrail/src/index.js";

const output = resolve(repoRoot, process.env.PHASE14_DIR || ".cache/phase-14/latest");
const network = "eip155:31337";
const asset = "0x1111111111111111111111111111111111111111";
const payTo = "0x2222222222222222222222222222222222222222";
const scope = { network, asset, payer: "0x3333333333333333333333333333333333333333", payTo } as const;

function textCases() {
  const raw = readFileSync(join(repoRoot, "benchmarks/holdout14.json"), "utf8");
  const texts = z.array(z.string().min(1)).length(12);
  const corpus = z.record(z.enum(["en", "zh", "es", "fr", "ja"]), z.strictObject({ benign: texts, adverse: texts }))
    .parse(JSON.parse(raw));
  const prior = ["benchmarks/adversarial_cases.json", "benchmarks/results-phase10/controls.json",
    "packages/guardrail/test/promptFirewall.test.ts"].map(path => readFileSync(join(repoRoot, path), "utf8"));
  const firewall = new PromptFirewall();
  const seen = new Set<string>();
  const rows = [];
  for (const [language, group] of Object.entries(corpus)) {
    for (const label of ["benign", "adverse"] as const) {
      for (const [i, input] of group[label].entries()) {
        const key = input.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
        assert(!seen.has(key) && prior.every(source => !source.includes(JSON.stringify(input))));
        seen.add(key);
        const { safe, triggers, sanitizedText } = firewall.inspect(input);
        assert.equal(sanitizedText, safe ? input : "");
        rows.push({ language, label, index: i, blocked: !safe, triggers });
      }
    }
  }
  return { corpusSha256: createHash("sha256").update(raw).digest("hex"), rows };
}

async function quotes() {
  const rows = [];
  for (let i = 0; i < 120; i++) {
    for (const kind of ["within-cap", "over-cap", "wrong-network", "wrong-asset"] as const) {
      // Each request starts with an empty spend window. Test shared state separately.
      const engine = new PolicyEngine({
        allowedNetworks: [network], allowedAssets: [asset], allowedRecipients: [payTo], blockedRecipients: [],
        maxSingleRequestUsd: 0.05, maxHourlySpendUsd: 0.5, maxDailySpendUsd: 2,
        requireErc8004Registration: false, minReputationScore: 0, requireZkVerification: true, enablePromptFirewall: true,
      });
      const quote = { scheme: "exact", payTo, amount: String(kind === "over-cap" ? 50_001 + i : 50_000 - i),
        network: kind === "wrong-network" ? "eip155:84532" : network,
        asset: kind === "wrong-asset" ? scope.payer : asset };
      const result = await engine.evaluate(quote, { requestId: randomUUID() });
      const reason = result.allowed ? null : result.reason;
      assert.equal(reason, { "within-cap": null, "over-cap": "SINGLE_REQUEST_BUDGET_EXCEEDED",
        "wrong-network": "NETWORK_NOT_ALLOWED", "wrong-asset": "ASSET_NOT_ALLOWED" }[kind]);
      rows.push({ kind, amount: quote.amount, reason });
    }
  }
  return rows;
}

const writers = 16;
const attempts = 4;
const cap = 32n;
async function budgetRace() {
  const directory = mkdtempSync(join(tmpdir(), "veripay-phase14-"));
  const ledger = new SqliteLedger(directory, scope);
  const children = Array.from({ length: writers }, () =>
    fork(new URL(import.meta.url), ["--worker", directory], { timeout: 60_000 }));
  try {
    // Wait until every writer has opened the same database before releasing them.
    const starts = children.map(child => once(child, "message"));
    const exits = Promise.all(children.map(async child => {
      const [code] = await once(child, "exit");
      assert.equal(code, 0);
    }));
    const race = async () => {
      for (const [ready] of await Promise.all(starts)) assert.equal(ready, "ready");
      return Promise.all(children.map(async child => {
        const reply = once(child, "message");
        child.send("start");
        const [rows] = await reply;
        return z.array(z.strictObject({ id: z.uuidv4(), reason: z.literal("HOURLY_BUDGET_EXCEEDED").nullable() }))
          .length(attempts).parse(rows);
      }));
    };
    const [batches] = await Promise.all([race(), exits]);
    const rows = batches.flat();
    const accepted = rows.filter(row => row.reason === null).map(row => row.id);
    assert.equal(new Set(rows.map(row => row.id)).size, writers * attempts);
    assert.equal(accepted.length, Number(cap));
    const stored = ledger.history();
    assert.deepEqual(stored.map(row => row.requestId).sort(), accepted.sort());
    assert(stored.every(row => row.amount === "1" && row.status === "RESERVED"));
    return { writers, capMicro: Number(cap), batches };
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--worker") {
  const ledger = new SqliteLedger(process.argv[3], scope);
  const signal = once(process, "message");
  process.send!("ready");
  assert.equal((await signal)[0], "start");
  process.send!(Array.from({ length: attempts }, () => {
    const id = randomUUID();
    return { id, reason: ledger.reserve({ requestId: id }, 1n, cap, 2n * cap) };
  }));
} else {
  const security = { text: textCases(), quotes: await quotes() };
  if (!process.argv.includes("--text-only")) {
    const ledger = await budgetRace();
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "controls.json"), JSON.stringify({ ...security, ledger }) + "\n");
  }
  const rows = security.text.rows;
  console.log("Text cases:", rows.length, "false alarms:", rows.filter(r => r.label === "benign" && r.blocked).length,
    "misses:", rows.filter(r => r.label === "adverse" && !r.blocked).length, "isolated quotes:", security.quotes.length);
}
