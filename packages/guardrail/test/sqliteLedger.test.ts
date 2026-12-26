import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteLedger } from "../src/index.js";

const scope = {
  network: "eip155:31337",
  payer: "0x1111111111111111111111111111111111111111",
  payTo: "0x2222222222222222222222222222222222222222",
  asset: "0x3333333333333333333333333333333333333333",
} as const;
const nonce = `0x${"ab".repeat(32)}` as const;
const tx = `0x${"12".repeat(32)}` as const;
const feedback = `0x${"34".repeat(32)}` as const;
const hour = 3_600_000;
let directory: string;
let now: number;
const open = () => new SqliteLedger(directory, scope, () => now);
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "veripay-ledger-"));
  now = 1000;
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("persistent payment reservations", () => {
  it("matches a full rescan through tied timestamps, partial expiry, denials and idle days", () => {
    const accepted: { at: number; amount: bigint }[] = [];
    const spent = (window: number) => accepted.reduce(
      (sum, entry) => entry.at > now - window ? sum + entry.amount : sum, 0n);
    const results = new Set<string | null>();
    const ledger = open();
    for (let step = 0; step < 320; step++) {
      if (step === 200) now += 24 * hour;
      else if (step % 3) now += hour / 4;
      const amount = BigInt(1 + step * 7 % 13);
      const expected = spent(hour) + amount > 32n ? "HOURLY_BUDGET_EXCEEDED"
        : spent(24 * hour) + amount > 500n ? "DAILY_BUDGET_EXCEEDED" : null;
      const result = ledger.reserve({ requestId: randomUUID() }, amount, 32n, 500n);
      expect(result).toBe(expected);
      results.add(result);
      if (!result) accepted.push({ at: now, amount });
    }
    expect(results).toEqual(new Set([null, "HOURLY_BUDGET_EXCEEDED", "DAILY_BUDGET_EXCEEDED"]));
    expect(open().history()).toHaveLength(100);
  }, 15_000);

  it("keeps exact rolling limits across restart, including failed attempts and expiry boundaries", () => {
    const amount = 2n ** 120n + 1n;
    const reserve = () => open().reserve({ requestId: randomUUID() }, amount, amount, amount * 2n);
    expect(reserve()).toBeNull();
    now += hour - 1;
    expect(reserve()).toBe("HOURLY_BUDGET_EXCEEDED");
    now++;
    expect(reserve()).toBeNull();
    now += 23 * hour - 1;
    expect(reserve()).toBe("DAILY_BUDGET_EXCEEDED");
    now++;
    expect(reserve()).toBeNull();
    expect(open().history()).toHaveLength(3);
  });

  it("shares limits across providers but isolates chains, assets and buyers", () => {
    const requestId = randomUUID();
    const reserve = (change: Partial<ConstructorParameters<typeof SqliteLedger>[1]>, id = requestId) =>
      new SqliteLedger(directory, { ...scope, ...change }, () => now)
        .reserve({ requestId: id }, 1n, 1n, 1n);
    expect(reserve({})).toBeNull();
    expect(reserve({ payTo: scope.asset }, randomUUID())).toBe("HOURLY_BUDGET_EXCEEDED");
    expect(reserve({ payer: scope.payTo })).toBeNull();
    expect(reserve({ asset: scope.payTo })).toBeNull();
    expect(reserve({ network: "eip155:84532" })).toBeNull();
  });

  it("retains request and nonce protection after daily expiry", () => {
    const requestId = randomUUID();
    expect(open().reserve({ requestId }, 1n, 1n, 1n)).toBeNull();
    expect(open().bindNonce({ requestId, nonce })).toBeNull();
    now += 24 * hour;
    expect(open().reserve({ requestId: requestId.toUpperCase() }, 1n, 1n, 1n)).toBe("REQUEST_REPLAY");
    expect(open().reserve({ requestId: randomUUID(), nonce }, 1n, 1n, 1n)).toBe("NONCE_REPLAY");
    expect(open().bindNonce({ requestId, nonce: tx })).toBe("REQUEST_REPLAY");
  });

  it("does not release reservations on clock rollback or malformed attempts", () => {
    const requestId = randomUUID();
    expect(open().reserve({ requestId }, 1n, 1n, 1n)).toBeNull();
    now--;
    expect(open().reserve({ requestId: randomUUID() }, 1n, 1n, 1n)).toBe("CLOCK_UNAVAILABLE");
    expect(open().reserve({ requestId: randomUUID() }, -1n, 1n, 1n)).toBe("INVALID_RESERVATION");
    now++;
    expect(open().reserve({ requestId: randomUUID() }, 1n, 1n, 1n)).toBe("HOURLY_BUDGET_EXCEEDED");
  });

  it("fails closed instead of silently replacing a damaged database", () => {
    open();
    writeFileSync(join(directory, readdirSync(directory)[0]), "not a database");
    expect(open).toThrow();
  });

  it.each(["ACCEPTED", "REJECTED"] as const)("does not overwrite %s on repeated reconciliation", status => {
    const requestId = randomUUID();
    expect(open().reserve({ requestId }, 1n, 1n, 1n)).toBeNull();
    expect(open().get(requestId)?.status).toBe("RESERVED");
    expect(open().bindNonce({ requestId, nonce })).toBeNull();
    open().startSigning(requestId, 5n);
    expect(() => open().startSigning(requestId, 6n)).toThrow();
    expect(open().get(requestId)?.status).toBe("UNCONFIRMED");
    expect(() => open().confirm(requestId, feedback, tx, 123)).toThrow();
    open().confirm(requestId, nonce, tx, 123);
    expect(open().get(requestId)?.status).toBe("SETTLED_INCOMPLETE");
    open().finish(requestId, tx, status, "decision", feedback);
    open().confirm(requestId, nonce, tx, 123);
    expect(() => open().confirm(requestId, nonce, feedback, 123)).toThrow();
    expect(open().get(requestId)).toMatchObject({ status, feedbackTx: feedback, settlementTx: tx, settlementGas: 123 });
  });

  it("requires feedback for local decisions and records proof-only decisions without a review", () => {
    for (const network of ["eip155:31337", "eip155:84532"]) {
      const ledger = new SqliteLedger(directory, { ...scope, network });
      const requestId = randomUUID();
      expect(ledger.reserve({ requestId }, 1n, 1n, 1n)).toBeNull();
      expect(ledger.bindNonce({ requestId, nonce })).toBeNull();
      ledger.startSigning(requestId, 5n);
      ledger.confirm(requestId, nonce, tx, 123);
      const finish = () => ledger.finish(requestId, tx, "ACCEPTED", "VERIFIED", null);
      if (network === "eip155:31337") {
        expect(finish).toThrow("feedback receipt");
        expect(ledger.get(requestId)?.status).toBe("SETTLED_INCOMPLETE");
      } else {
        finish();
        expect(ledger.get(requestId)).toMatchObject({ status: "ACCEPTED", feedbackTx: null });
      }
    }
  });

  it("serializes reservations by separate Node processes competing for one budget", async () => {
    const child = `
      import { SqliteLedger } from "./src/sqliteLedger.ts";
      const ledger = new SqliteLedger(process.argv[1], JSON.parse(process.argv[2]));
      console.log(ledger.reserve({ requestId: process.argv[3] }, 1n, 1n, 1n) ?? "OK");
    `;
    const outcomes = await Promise.all([randomUUID(), randomUUID()].map(requestId => promisify(execFile)(
      process.execPath, ["--import", "tsx", "--input-type=module", "-e", child, directory, JSON.stringify(scope), requestId],
      { cwd: new URL("../", import.meta.url) })));
    expect(outcomes.map(result => result.stdout.trim()).sort()).toEqual(["HOURLY_BUDGET_EXCEEDED", "OK"]);
    expect(open().history()).toHaveLength(1);
  }, 15_000);
});
