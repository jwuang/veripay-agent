import { SpendAttemptSchema, type SpendAttempt, type SpendRejection } from "./types.js";

export const HOUR_MS = 60 * 60 * 1_000;
export const DAY_MS = 24 * HOUR_MS;

export function validBudget(amount: bigint, hourlyCap: bigint, dailyCap: bigint) {
  return typeof amount === "bigint" && amount > 0n &&
    typeof hourlyCap === "bigint" && hourlyCap >= 0n &&
    typeof dailyCap === "bigint" && dailyCap >= 0n;
}

type Entry = { atMs: number; amount: bigint };

// Reservations arrive in clock order. Each window removes an entry from its sum exactly once.
class SpendWindow {
  private entries: Entry[] = [];
  private head = 0;
  private total = 0n;

  spentSince(cutoff: number): bigint {
    while (this.head < this.entries.length && this.entries[this.head].atMs <= cutoff) {
      this.total -= this.entries[this.head++].amount;
    }
    // Compact in batches to avoid shifting the remaining queue on each expiry.
    if (this.head > 0 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
    return this.total;
  }

  add(entry: Entry): void {
    this.entries.push(entry);
    this.total += entry.amount;
  }
}

export class SpendLedger {
  private readonly hourly = new SpendWindow();
  private readonly daily = new SpendWindow();
  private readonly requests = new Map<string, string | undefined>();
  private readonly nonces = new Set<string>();
  private lastAtMs = -1;

  constructor(private readonly clock: () => number = Date.now) {}

  // Synchronous check and reservation prevent two concurrent approvals from spending the same budget.
  reserve(input: SpendAttempt, amount: bigint, hourlyCap: bigint, dailyCap: bigint): SpendRejection | null {
    const parsed = SpendAttemptSchema.safeParse(input);
    if (!parsed.success || !validBudget(amount, hourlyCap, dailyCap)) return "INVALID_RESERVATION";
    const attempt = parsed.data;
    if (this.requests.has(attempt.requestId)) return "REQUEST_REPLAY";
    if (attempt.nonce && this.nonces.has(attempt.nonce)) return "NONCE_REPLAY";

    let now: number;
    try {
      now = this.clock();
    } catch {
      return "CLOCK_UNAVAILABLE";
    }
    if (!Number.isSafeInteger(now) || now < 0 || now < this.lastAtMs) return "CLOCK_UNAVAILABLE";
    this.lastAtMs = now;

    const hourly = this.hourly.spentSince(now - HOUR_MS);
    const daily = this.daily.spentSince(now - DAY_MS);
    if (hourly + amount > hourlyCap) return "HOURLY_BUDGET_EXCEEDED";
    if (daily + amount > dailyCap) return "DAILY_BUDGET_EXCEEDED";

    const entry = { atMs: now, amount };
    this.hourly.add(entry);
    this.daily.add(entry);
    this.requests.set(attempt.requestId, attempt.nonce);
    if (attempt.nonce) this.nonces.add(attempt.nonce);
    return null;
  }

  // x402 generates the nonce after the request budget is reserved, just before signing.
  bindNonce(input: SpendAttempt): SpendRejection | null {
    const parsed = SpendAttemptSchema.safeParse(input);
    if (!parsed.success || !parsed.data.nonce) return "INVALID_RESERVATION";
    const { requestId, nonce } = parsed.data;
    if (!this.requests.has(requestId)) return "INVALID_RESERVATION";
    if (this.requests.get(requestId) !== undefined) return "REQUEST_REPLAY";
    if (this.nonces.has(nonce)) return "NONCE_REPLAY";
    this.requests.set(requestId, nonce);
    this.nonces.add(nonce);
    return null;
  }
}
