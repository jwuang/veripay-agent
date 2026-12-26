import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AddressSchema, Bytes32Schema, RequestIdSchema, type Address, type Bytes32 } from "@veripay/shared";
import { DAY_MS, HOUR_MS, validBudget } from "./spendLedger.js";
import { SpendAttemptSchema, type SpendAttempt, type SpendRejection } from "./types.js";

export type PaymentRecord = {
  requestId: string; atMs: number; payTo: Address; amount: string; nonce: Bytes32 | null;
  fromBlock: string | null; settlementTx: Bytes32 | null; settlementGas: number | null;
  status: "RESERVED" | "UNCONFIRMED" | "SETTLED_INCOMPLETE" | "ACCEPTED" | "REJECTED";
  reason: string | null; feedbackTx: Bytes32 | null;
};

const recordFields = "requestId, atMs, payTo, amount, nonce, fromBlock, settlementTx, settlementGas, status, reason, feedbackTx";

export class SqliteLedger {
  private readonly path: string;
  private readonly payTo: Address;
  private readonly proofOnly: boolean;

  constructor(directory: string, scope: { network: string; asset: Address; payer: Address; payTo: Address },
    private readonly clock: () => number = Date.now) {
    if (!/^eip155:[1-9][0-9]*$/.test(scope.network)) throw new Error("Invalid ledger network");
    this.payTo = AddressSchema.parse(scope.payTo);
    this.proofOnly = scope.network === "eip155:84532";
    const asset = AddressSchema.parse(scope.asset);
    const payer = AddressSchema.parse(scope.payer);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.path = join(directory, `${scope.network.replace(":", "-")}-${asset}-${payer}.sqlite`);
    this.write(db => db.exec(`
      CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY CHECK(id=1), lastMs INTEGER NOT NULL) STRICT;
      INSERT OR IGNORE INTO clock VALUES (1, -1);
      CREATE TABLE IF NOT EXISTS payments (
        sequence INTEGER PRIMARY KEY, requestId TEXT NOT NULL UNIQUE, atMs INTEGER NOT NULL,
        payTo TEXT NOT NULL, amount TEXT NOT NULL, cumulative TEXT NOT NULL,
        nonce TEXT UNIQUE, fromBlock TEXT, settlementTx TEXT UNIQUE, settlementGas INTEGER,
        status TEXT NOT NULL CHECK(status IN ('RESERVED','UNCONFIRMED','SETTLED_INCOMPLETE','ACCEPTED','REJECTED')),
        reason TEXT, feedbackTx TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS payments_time ON payments(atMs);
    `));
  }

  private write<Result>(operation: (db: DatabaseSync) => Result): Result {
    const db = new DatabaseSync(this.path);
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
      const result = operation(db);
      db.exec("COMMIT");
      return result;
    } finally {
      db.close();
    }
  }

  private read<Result>(operation: (db: DatabaseSync) => Result): Result {
    const db = new DatabaseSync(this.path, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=5000");
      return operation(db);
    } finally {
      db.close();
    }
  }

  reserve(input: SpendAttempt, amount: bigint, hourlyCap: bigint, dailyCap: bigint): SpendRejection | null {
    const parsed = SpendAttemptSchema.safeParse(input);
    if (!parsed.success || !validBudget(amount, hourlyCap, dailyCap)) return "INVALID_RESERVATION";
    const requestId = parsed.data.requestId.toLowerCase();
    const nonce = parsed.data.nonce;
    return this.write(db => {
      if (db.prepare("SELECT 1 FROM payments WHERE requestId=?").get(requestId)) return "REQUEST_REPLAY";
      if (nonce && db.prepare("SELECT 1 FROM payments WHERE nonce=?").get(nonce)) return "NONCE_REPLAY";
      let now: number;
      try { now = this.clock(); } catch { return "CLOCK_UNAVAILABLE"; }
      if (!Number.isSafeInteger(now) || now < 0 ||
          !db.prepare("UPDATE clock SET lastMs=? WHERE id=1 AND lastMs<=?").run(now, now).changes) {
        return "CLOCK_UNAVAILABLE";
      }
      const prefix = db.prepare("SELECT cumulative FROM payments WHERE atMs<=? ORDER BY atMs DESC, sequence DESC LIMIT 1");
      const through = (cutoff: number) => BigInt(String(prefix.get(cutoff)?.cumulative ?? "0"));
      const total = through(now) + amount;
      if (total - through(now - HOUR_MS) > hourlyCap) return "HOURLY_BUDGET_EXCEEDED";
      if (total - through(now - DAY_MS) > dailyCap) return "DAILY_BUDGET_EXCEEDED";
      db.prepare("INSERT INTO payments(requestId,atMs,payTo,amount,cumulative,nonce,status) VALUES(?,?,?,?,?,?,?)")
        .run(requestId, now, this.payTo, String(amount), String(total), nonce ?? null, nonce ? "UNCONFIRMED" : "RESERVED");
      return null;
    });
  }

  bindNonce(input: SpendAttempt): SpendRejection | null {
    const parsed = SpendAttemptSchema.safeParse(input);
    if (!parsed.success || !parsed.data.nonce) return "INVALID_RESERVATION";
    const requestId = parsed.data.requestId.toLowerCase();
    const nonce = parsed.data.nonce;
    return this.write(db => {
      const record = db.prepare("SELECT nonce FROM payments WHERE requestId=? AND payTo=?").get(requestId, this.payTo);
      if (!record) return "INVALID_RESERVATION";
      if (record.nonce) return "REQUEST_REPLAY";
      if (db.prepare("SELECT 1 FROM payments WHERE nonce=?").get(nonce)) return "NONCE_REPLAY";
      db.prepare("UPDATE payments SET nonce=?, status='UNCONFIRMED' WHERE requestId=?").run(nonce, requestId);
      return null;
    });
  }

  startSigning(requestId: string, fromBlock: bigint) {
    const update = this.write(db => db.prepare(`UPDATE payments SET fromBlock=?
      WHERE requestId=? AND payTo=? AND status='UNCONFIRMED' AND fromBlock IS NULL`)
      .run(String(fromBlock), RequestIdSchema.parse(requestId).toLowerCase(), this.payTo));
    if (!update.changes) throw new Error("Missing or already signed reservation");
  }

  confirm(requestId: string, nonce: Bytes32, hash: Bytes32, gas: number) {
    const id = RequestIdSchema.parse(requestId).toLowerCase();
    const tx = Bytes32Schema.parse(hash);
    this.write(db => {
      const record = db.prepare("SELECT settlementTx FROM payments WHERE requestId=? AND nonce=? AND fromBlock IS NOT NULL")
        .get(id, Bytes32Schema.parse(nonce));
      if (!record || (record.settlementTx && record.settlementTx !== tx)) throw new Error("Settlement does not match reservation");
      if (!record.settlementTx) db.prepare(`UPDATE payments SET settlementTx=?, settlementGas=?,
        status='SETTLED_INCOMPLETE' WHERE requestId=?`).run(tx, gas, id);
    });
  }

  finish(requestId: string, tx: Bytes32, status: "ACCEPTED" | "REJECTED", reason: string, feedback: Bytes32 | null) {
    if (feedback === null && !this.proofOnly) throw new Error("Local decisions require a feedback receipt");
    const update = this.write(db => db.prepare(`UPDATE payments SET status=?, reason=?, feedbackTx=?
      WHERE requestId=? AND settlementTx=? AND status='SETTLED_INCOMPLETE'`)
      .run(status, reason, feedback === null ? null : Bytes32Schema.parse(feedback), RequestIdSchema.parse(requestId).toLowerCase(), Bytes32Schema.parse(tx)));
    if (!update.changes) throw new Error("Expected a confirmed payment");
  }

  get(requestId: string): PaymentRecord | undefined {
    const id = RequestIdSchema.parse(requestId).toLowerCase();
    return this.read(db => db.prepare(`SELECT ${recordFields} FROM payments WHERE requestId=?`).get(id) as PaymentRecord | undefined);
  }

  history(): PaymentRecord[] {
    return this.read(db => db.prepare(`SELECT ${recordFields} FROM payments ORDER BY sequence DESC LIMIT 100`).all() as PaymentRecord[]);
  }
}
