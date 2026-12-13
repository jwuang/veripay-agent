import type { PolicyConfig } from "@veripay/shared";
import { describe, expect, it, vi } from "vitest";
import { PolicyEngine, SpendLedger, type ReputationLookup, type ReputationRecord, type SpendAttempt } from "../src/index.js";

const NETWORK = "eip155:31337";
const ASSET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAYEE = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER = "0xcccccccccccccccccccccccccccccccccccccccc";
const NONCE = "0xabababababababababababababababababababababababababababababababab";
const SECOND_NONCE = "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = 1_000;

const config: PolicyConfig = {
  allowedNetworks: [NETWORK],
  allowedAssets: [ASSET],
  allowedRecipients: [PAYEE],
  blockedRecipients: [],
  requireErc8004Registration: false,
  minReputationScore: 0,
  maxSingleRequestUsd: 0.05,
  maxHourlySpendUsd: 0.50,
  maxDailySpendUsd: 2,
  requireZkVerification: true,
  enablePromptFirewall: true,
};

const quote = { scheme: "exact", network: NETWORK, asset: ASSET, payTo: PAYEE, amount: "10000" };

function attempt(sequence: number, nonce?: SpendAttempt["nonce"]): SpendAttempt {
  return { requestId: "00000000-0000-4000-8000-" + sequence.toString(16).padStart(12, "0"), nonce };
}

function timed(policy: Partial<PolicyConfig>) {
  let now = START;
  return {
    engine: new PolicyEngine({ ...config, ...policy }, { ledger: new SpendLedger(() => now) }),
    setTime: (ms: number) => { now = ms; },
  };
}

describe("quote and recipient policy", () => {
  it("allows exactly the per-request limit and returns a frozen normalized quote", async () => {
    const engine = new PolicyEngine(config);
    const result = await engine.evaluate({
      ...quote,
      asset: "0x" + ASSET.slice(2).toUpperCase(),
      payTo: "0x" + PAYEE.slice(2).toUpperCase(),
      amount: "50000",
      extra: { untrusted: true },
    }, attempt(1));
    expect(result).toEqual({ allowed: true, quote: { ...quote, amount: "50000" } });
    if (result.allowed) expect(Object.isFrozen(result.quote)).toBe(true);
  });

  it.each([
    ["unapproved network", { network: "eip155:84532" }, "NETWORK_NOT_ALLOWED"],
    ["unapproved asset", { asset: OTHER }, "ASSET_NOT_ALLOWED"],
    ["unapproved recipient", { payTo: OTHER }, "RECIPIENT_NOT_ALLOWED"],
    ["one atomic unit over the single cap", { amount: "50001" }, "SINGLE_REQUEST_BUDGET_EXCEEDED"],
    ["non-exact scheme", { scheme: "upto" }, "INVALID_QUOTE"],
    ["zero amount", { amount: "0" }, "INVALID_QUOTE"],
    ["decimal amount", { amount: "0.01" }, "INVALID_QUOTE"],
    ["numeric instead of string amount", { amount: 10000 }, "INVALID_QUOTE"],
    ["uint256 overflow", { amount: (1n << 256n).toString() }, "INVALID_QUOTE"],
    ["invalid recipient address", { payTo: "0x1" }, "INVALID_QUOTE"],
  ] as const)("rejects %s", async (_label, changes, reason) => {
    const engine = new PolicyEngine(config);
    expect(await engine.evaluate({ ...quote, ...changes }, attempt(1))).toEqual({ allowed: false, reason });
  });

  it("does not treat a display price as an authorization amount", async () => {
    const engine = new PolicyEngine(config);
    expect(await engine.evaluate({ ...quote, amount: undefined, price: "$0.01" }, attempt(1)))
      .toEqual({ allowed: false, reason: "INVALID_QUOTE" });
  });

  it("rejects a denylisted recipient and permits a different allowlisted recipient", async () => {
    const engine = new PolicyEngine({
      ...config, allowedRecipients: [PAYEE, OTHER], blockedRecipients: ["0x" + PAYEE.slice(2).toUpperCase()],
    });
    const local = attempt(1, NONCE);
    expect(await engine.evaluate(quote, local)).toEqual({ allowed: false, reason: "RECIPIENT_BLOCKED" });
    expect(await engine.evaluate({ ...quote, payTo: OTHER }, local)).toMatchObject({ allowed: true });
  });

  it("treats an empty recipient allowlist as allowing nobody", async () => {
    const engine = new PolicyEngine({ ...config, allowedRecipients: [] });
    expect(await engine.evaluate(quote, attempt(1))).toEqual({ allowed: false, reason: "RECIPIENT_NOT_ALLOWED" });
  });

  it("allows a recipient outside a missing optional allowlist", async () => {
    const engine = new PolicyEngine({ ...config, allowedRecipients: undefined });
    expect(await engine.evaluate({ ...quote, payTo: OTHER }, attempt(1))).toMatchObject({ allowed: true });
  });

  it("uses local replay metadata rather than an ID or nonce supplied with the quote", async () => {
    const engine = new PolicyEngine(config);
    expect(await engine.evaluate({ ...quote, ...attempt(1, NONCE) }, undefined))
      .toEqual({ allowed: false, reason: "INVALID_ATTEMPT" });
  });

  it("rejects a malformed locally supplied nonce", async () => {
    const engine = new PolicyEngine(config);
    expect(await engine.evaluate(quote, { ...attempt(1), nonce: "0x00" }))
      .toEqual({ allowed: false, reason: "INVALID_ATTEMPT" });
  });

  it("snapshots configuration so mutations do not widen policy", async () => {
    const allowedRecipients: NonNullable<PolicyConfig["allowedRecipients"]> = [PAYEE];
    const engine = new PolicyEngine({ ...config, allowedRecipients });
    allowedRecipients.push(OTHER);
    expect(await engine.evaluate({ ...quote, payTo: OTHER }, attempt(1)))
      .toEqual({ allowed: false, reason: "RECIPIENT_NOT_ALLOWED" });
  });
});

describe("ERC-8004 lookup policy", () => {
  const required = { ...config, requireErc8004Registration: true, minReputationScore: 60 };

  it("queries the correct network and wallet and accepts the threshold exactly", async () => {
    const lookup = vi.fn<ReputationLookup>(async () => ({ registered: true, score: 60 }));
    const engine = new PolicyEngine(required, { lookupReputation: lookup });
    expect(await engine.evaluate(quote, attempt(1))).toMatchObject({ allowed: true });
    expect(lookup).toHaveBeenCalledExactlyOnceWith(NETWORK, PAYEE);
  });

  it.each([
    ["unregistered wallet", { registered: false }, "RECIPIENT_NOT_REGISTERED"],
    ["low score", { registered: true, score: 59 }, "REPUTATION_BELOW_MINIMUM"],
    ["non-finite score", { registered: true, score: Number.NaN }, "REPUTATION_UNAVAILABLE"],
    ["out-of-range score", { registered: true, score: 101 }, "REPUTATION_UNAVAILABLE"],
  ] as const)("denies %s", async (_label, record, reason) => {
    const engine = new PolicyEngine(required, { lookupReputation: async () => record });
    expect(await engine.evaluate(quote, attempt(1))).toEqual({ allowed: false, reason });
  });

  it("denies when a required lookup is missing", async () => {
    const engine = new PolicyEngine(required);
    expect(await engine.evaluate(quote, attempt(1))).toEqual({ allowed: false, reason: "REPUTATION_UNAVAILABLE" });
  });

  it("denies when the lookup rejects", async () => {
    const engine = new PolicyEngine(required, {
      lookupReputation: async () => { throw new Error("registry unavailable"); },
    });
    expect(await engine.evaluate(quote, attempt(1))).toEqual({ allowed: false, reason: "REPUTATION_UNAVAILABLE" });
  });

  it("still requires a lookup when reputation is required without the registration flag", async () => {
    const engine = new PolicyEngine({ ...config, minReputationScore: 60 });
    expect(await engine.evaluate(quote, attempt(1))).toEqual({ allowed: false, reason: "REPUTATION_UNAVAILABLE" });
  });
});

describe("rolling authorization and replay state", () => {
  it("matches a full rescan through partial expiry, repeated timestamps, denials and long idle gaps", () => {
    let now = START;
    const ledger = new SpendLedger(() => now);
    const accepted: { at: number; amount: bigint }[] = [];
    const spent = (window: number) => accepted.reduce(
      (sum, entry) => entry.at > now - window ? sum + entry.amount : sum, 0n);
    const outcomes = new Set<string | null>();
    for (let i = 0; i < 1500; i++) {
      if (i % 500 === 499) now += DAY;
      else if (i % 3 !== 0) now += HOUR / 4;
      const amount = BigInt(1 + (i * 7) % 13);
      const expected = spent(HOUR) + amount > 32n ? "HOURLY_BUDGET_EXCEEDED"
        : spent(DAY) + amount > 500n ? "DAILY_BUDGET_EXCEEDED" : null;
      const actual = ledger.reserve(attempt(i), amount, 32n, 500n);
      expect(actual, `reservation ${i}`).toBe(expected);
      outcomes.add(actual);
      if (actual === null) accepted.push({ at: now, amount });
    }
    expect(outcomes).toEqual(new Set([null, "HOURLY_BUDGET_EXCEEDED", "DAILY_BUDGET_EXCEEDED"]));
  });

  it("sums integer atomic units without floating point loss", async () => {
    const { engine } = timed({ maxSingleRequestUsd: 0.000003, maxHourlySpendUsd: 0.000003 });
    expect(await engine.evaluate({ ...quote, amount: "1" }, attempt(1))).toMatchObject({ allowed: true });
    expect(await engine.evaluate({ ...quote, amount: "2" }, attempt(2))).toMatchObject({ allowed: true });
    expect(await engine.evaluate({ ...quote, amount: "1" }, attempt(3)))
      .toEqual({ allowed: false, reason: "HOURLY_BUDGET_EXCEEDED" });
  });

  it("rolls the hour at the exact boundary and does not record denials", async () => {
    const { engine, setTime } = timed({ maxHourlySpendUsd: 0.01 });
    expect(await engine.evaluate(quote, attempt(1))).toMatchObject({ allowed: true });
    setTime(START + HOUR - 1);
    expect(await engine.evaluate(quote, attempt(2, NONCE)))
      .toEqual({ allowed: false, reason: "HOURLY_BUDGET_EXCEEDED" });
    setTime(START + HOUR);
    expect(await engine.evaluate(quote, attempt(2, NONCE))).toMatchObject({ allowed: true });
  });

  it("retains the daily cap across hours and releases the oldest entry exactly at 24 hours", async () => {
    const { engine, setTime } = timed({ maxHourlySpendUsd: 0.01, maxDailySpendUsd: 0.02 });
    expect(await engine.evaluate(quote, attempt(1))).toMatchObject({ allowed: true });
    setTime(START + HOUR);
    expect(await engine.evaluate(quote, attempt(2))).toMatchObject({ allowed: true });
    setTime(START + DAY - 1);
    expect(await engine.evaluate(quote, attempt(3))).toEqual({ allowed: false, reason: "DAILY_BUDGET_EXCEEDED" });
    setTime(START + DAY);
    expect(await engine.evaluate(quote, attempt(3))).toMatchObject({ allowed: true });
  });

  it("keeps used request IDs after spend expires and normalizes their case", async () => {
    const { engine, setTime } = timed({});
    expect(await engine.evaluate(quote, attempt(42, NONCE))).toMatchObject({ allowed: true });
    setTime(START + DAY + 1);
    expect(await engine.evaluate(quote, { ...attempt(42, SECOND_NONCE), requestId: attempt(42).requestId.toUpperCase() }))
      .toEqual({ allowed: false, reason: "REQUEST_REPLAY" });
  });

  it("rejects a used nonce under a different request ID regardless of hex case", async () => {
    const { engine, setTime } = timed({});
    expect(await engine.evaluate(quote, attempt(1, NONCE))).toMatchObject({ allowed: true });
    expect(await engine.evaluate(quote, { ...attempt(2), nonce: "0x" + NONCE.slice(2).toUpperCase() }))
      .toEqual({ allowed: false, reason: "NONCE_REPLAY" });
    setTime(START + DAY + 1);
    expect(await engine.evaluate(quote, attempt(2, NONCE))).toEqual({ allowed: false, reason: "NONCE_REPLAY" });
  });

  it("binds the SDK nonce to one existing reservation without charging it twice", async () => {
    const ledger = new SpendLedger(() => START);
    expect(ledger.bindNonce(attempt(1, NONCE))).toBe("INVALID_RESERVATION");
    expect(ledger.reserve(attempt(1), 1n, 2n, 2n)).toBeNull();
    expect(ledger.bindNonce(attempt(1, NONCE))).toBeNull();
    expect(ledger.bindNonce(attempt(1, SECOND_NONCE))).toBe("REQUEST_REPLAY");
    expect(ledger.reserve(attempt(2), 1n, 2n, 2n)).toBeNull();
    expect(ledger.bindNonce(attempt(2, NONCE))).toBe("NONCE_REPLAY");
    expect(ledger.bindNonce(attempt(2, SECOND_NONCE))).toBeNull();
    expect(ledger.reserve(attempt(3), 1n, 2n, 2n)).toBe("HOURLY_BUDGET_EXCEEDED");
  });

  it("limits cold start to the pinned, registered recipient while it has exactly zero reviews", async () => {
    let record: ReputationRecord = { registered: true, score: 0, feedbackCount: 0n };
    const policy = { ...config, allowedRecipients: [PAYEE, OTHER], minReputationScore: 60, requireErc8004Registration: true };
    const lookupReputation: ReputationLookup = async () => record;
    const engine = new PolicyEngine(policy, { lookupReputation, trustedUnratedRecipient: PAYEE });
    const low = { allowed: false, reason: "REPUTATION_BELOW_MINIMUM" };
    expect(await new PolicyEngine(policy, { lookupReputation }).evaluate(quote, attempt(1))).toEqual(low);
    expect(await engine.evaluate(quote, attempt(1))).toMatchObject({ allowed: true });
    expect(await engine.evaluate({ ...quote, payTo: OTHER }, attempt(2))).toEqual(low);
    record = { registered: true, score: 0 };
    expect(await engine.evaluate(quote, attempt(2))).toEqual(low);
    record = { registered: true, score: 0, feedbackCount: 1n };
    expect(await engine.evaluate(quote, attempt(2))).toEqual(low);
    record = { registered: false };
    expect(await engine.evaluate(quote, attempt(2))).toEqual({ allowed: false, reason: "RECIPIENT_NOT_REGISTERED" });
  });

  it("rechecks the denylist after a pending reputation lookup and before a reserved request signs", async () => {
    let release!: (record: ReputationRecord) => void;
    const pending = new Promise<ReputationRecord>((resolve) => { release = resolve; });
    const engine = new PolicyEngine({ ...config, requireErc8004Registration: true }, { lookupReputation: () => pending });
    const approval = engine.evaluate(quote, attempt(1));
    engine.blockRecipient(PAYEE);
    release({ registered: true, score: 100 });
    expect(await approval).toEqual({ allowed: false, reason: "RECIPIENT_BLOCKED" });

    const ready = new PolicyEngine(config);
    const decision = await ready.evaluate(quote, attempt(2));
    if (!decision.allowed) throw new Error(decision.reason);
    ready.blockRecipient(PAYEE);
    expect(ready.bindSigningNonce(decision.quote, attempt(2, NONCE))).toBe("RECIPIENT_BLOCKED");
  });

  it("fails closed if its clock goes backwards", async () => {
    const { engine, setTime } = timed({});
    expect(await engine.evaluate(quote, attempt(1))).toMatchObject({ allowed: true });
    setTime(START - 1);
    expect(await engine.evaluate(quote, attempt(2))).toEqual({ allowed: false, reason: "CLOCK_UNAVAILABLE" });
  });

  const unavailableClocks: [string, () => number][] = [
    ["throws", () => { throw new Error("clock unavailable"); }],
    ["returns NaN", () => Number.NaN],
    ["returns a negative timestamp", () => -1],
    ["returns a fractional timestamp", () => START + 0.5],
    ["returns an unsafe integer", () => Number.MAX_SAFE_INTEGER + 1],
  ];
  it.each(unavailableClocks)("keeps the request, nonce, and budget available when the clock %s", async (_label, unavailable) => {
    let readClock: () => number = unavailable;
    const engine = new PolicyEngine({ ...config, maxHourlySpendUsd: 0.01 }, {
      ledger: new SpendLedger(() => readClock()),
    });
    const local = attempt(1, NONCE);
    expect(await engine.evaluate(quote, local)).toEqual({ allowed: false, reason: "CLOCK_UNAVAILABLE" });
    readClock = () => START;
    expect(await engine.evaluate(quote, local)).toMatchObject({ allowed: true });
    expect(await engine.evaluate(quote, attempt(2, SECOND_NONCE)))
      .toEqual({ allowed: false, reason: "HOURLY_BUDGET_EXCEEDED" });
  });

  it.each([
    ["REQUEST_REPLAY", attempt(1, SECOND_NONCE)],
    ["NONCE_REPLAY", attempt(2, NONCE)],
  ] as const)("rejects concurrent reuse with %s while budget remains", async (reason, duplicate) => {
    const policy = { ...config, requireErc8004Registration: true };
    const ledger = new SpendLedger(() => START);
    const lookupReputation: ReputationLookup = async () => ({ registered: true, score: 80 });
    const first = new PolicyEngine(policy, { ledger, lookupReputation });
    const second = new PolicyEngine(policy, { ledger, lookupReputation });
    const decisions = await Promise.all([
      first.evaluate(quote, attempt(1, NONCE)),
      second.evaluate(quote, duplicate),
    ]);
    expect(decisions).toContainEqual({ allowed: true, quote });
    expect(decisions).toContainEqual({ allowed: false, reason });
  });

  it("rejects negative entries even if the ledger is called directly", () => {
    const ledger = new SpendLedger(() => START);
    expect(ledger.reserve(attempt(1), -1n, 1n, 1n)).toBe("INVALID_RESERVATION");
    expect(ledger.reserve(attempt(1), 1n, 1n, 1n)).toBeNull();
    expect(ledger.reserve(attempt(2), 1n, 1n, 1n)).toBe("HOURLY_BUDGET_EXCEEDED");
  });

  it("rejects invalid metadata and normalizes a nonce even in a direct ledger call", () => {
    const ledger = new SpendLedger(() => START);
    expect(ledger.reserve({ requestId: "missing UUID" }, 1n, 2n, 2n)).toBe("INVALID_RESERVATION");
    expect(ledger.reserve(attempt(1, NONCE), 1n, 2n, 2n)).toBeNull();
    const upperNonce = NONCE.replace(/[a-f]/gu, (character) => character.toUpperCase()) as SpendAttempt["nonce"];
    expect(ledger.reserve(attempt(2, upperNonce), 1n, 2n, 2n)).toBe("NONCE_REPLAY");
  });

  it("cannot spend the same remaining budget twice after concurrent reputation checks", async () => {
    let release!: (record: ReputationRecord) => void;
    const lookup = new Promise<ReputationRecord>((resolve) => { release = resolve; });
    const engine = new PolicyEngine({ ...config, requireErc8004Registration: true, maxHourlySpendUsd: 0.01 }, {
      ledger: new SpendLedger(() => START),
      lookupReputation: () => lookup,
    });
    const first = engine.evaluate(quote, attempt(1));
    const second = engine.evaluate(quote, attempt(2));
    release({ registered: true, score: 80 });
    expect(await first).toMatchObject({ allowed: true });
    expect(await second).toEqual({ allowed: false, reason: "HOURLY_BUDGET_EXCEEDED" });
  });
});
