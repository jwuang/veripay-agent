import { SpendAttemptSchema, type SpendAttempt, type SpendRejection } from "./types.js";

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

export class SpendLedger {
  private entries: { atMs: number; amount: bigint }[] = [];
  private readonly requests = new Map<string, string | undefined>();
  private readonly nonces = new Set<string>();
  private lastAtMs = -1;

  constructor(private readonly clock: () => number = Date.now) {}

  // Synchronous check and reservation prevent two concurrent approvals from spending the same budget.
  reserve(input: SpendAttempt, amount: bigint, hourlyCap: bigint, dailyCap: bigint): SpendRejection | null {
    const parsed = SpendAttemptSchema.safeParse(input);
    if (
      !parsed.success || typeof amount !== "bigint" || amount <= 0n ||
      typeof hourlyCap !== "bigint" || hourlyCap < 0n ||
      typeof dailyCap !== "bigint" || dailyCap < 0n
    ) return "INVALID_RESERVATION";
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

    this.entries = this.entries.filter(({ atMs }) => atMs > now - DAY_MS);
    let hourly = amount;
    let daily = amount;
    for (const entry of this.entries) {
      daily += entry.amount;
      if (entry.atMs > now - HOUR_MS) hourly += entry.amount;
    }
    if (hourly > hourlyCap) return "HOURLY_BUDGET_EXCEEDED";
    if (daily > dailyCap) return "DAILY_BUDGET_EXCEEDED";

    this.entries.push({ atMs: now, amount });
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
