import { AddressSchema, PaymentQuoteSchema, PolicyConfigSchema, type Address, type PaymentQuote, type PolicyConfig } from "@veripay/shared";
import { SpendLedger } from "./spendLedger.js";
import {
  ReputationRecordSchema,
  SpendAttemptSchema,
  type PolicyDecision,
  type PolicyRejection,
  type ReputationLookup,
  type SpendAttempt,
} from "./types.js";

function microUsdc(usd: number): bigint {
  const [whole, fraction = ""] = String(usd).split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

function deny(reason: PolicyRejection): PolicyDecision {
  return { allowed: false, reason };
}

type Ledger = Pick<SpendLedger, "reserve" | "bindNonce">;

export class PolicyEngine {
  private readonly policy: PolicyConfig;
  private readonly singleCap: bigint;
  private readonly hourlyCap: bigint;
  private readonly dailyCap: bigint;
  private readonly ledger: Ledger;
  private readonly lookupReputation?: ReputationLookup;
  private readonly trustedUnratedRecipient?: Address;

  constructor(config: unknown, options: { ledger?: Ledger; lookupReputation?: ReputationLookup; trustedUnratedRecipient?: Address } = {}) {
    this.policy = PolicyConfigSchema.parse(config);
    this.singleCap = microUsdc(this.policy.maxSingleRequestUsd);
    this.hourlyCap = microUsdc(this.policy.maxHourlySpendUsd);
    this.dailyCap = microUsdc(this.policy.maxDailySpendUsd);
    this.ledger = options.ledger ?? new SpendLedger();
    this.lookupReputation = options.lookupReputation;
    this.trustedUnratedRecipient = AddressSchema.optional().parse(options.trustedUnratedRecipient);
  }

  // The caller supplies a stable local request ID, never an ID taken from the server's quote.
  async evaluate(input: unknown, localAttempt: unknown): Promise<PolicyDecision> {
    const parsedQuote = PaymentQuoteSchema.safeParse(input);
    if (!parsedQuote.success) return deny("INVALID_QUOTE");
    const attempt = SpendAttemptSchema.safeParse(localAttempt);
    if (!attempt.success) return deny("INVALID_ATTEMPT");
    const quote = parsedQuote.data;
    const policy = this.policy;

    if (!policy.allowedNetworks.includes(quote.network)) return deny("NETWORK_NOT_ALLOWED");
    if (!policy.allowedAssets.includes(quote.asset)) return deny("ASSET_NOT_ALLOWED");
    if (policy.blockedRecipients.includes(quote.payTo)) return deny("RECIPIENT_BLOCKED");
    if (policy.allowedRecipients && !policy.allowedRecipients.includes(quote.payTo)) {
      return deny("RECIPIENT_NOT_ALLOWED");
    }
    const amount = BigInt(quote.amount);
    if (amount > this.singleCap) return deny("SINGLE_REQUEST_BUDGET_EXCEEDED");

    if (policy.requireErc8004Registration || policy.minReputationScore > 0) {
      if (!this.lookupReputation) return deny("REPUTATION_UNAVAILABLE");
      try {
        const record = ReputationRecordSchema.safeParse(await this.lookupReputation(quote.network, quote.payTo));
        if (!record.success) return deny("REPUTATION_UNAVAILABLE");
        if (!record.data.registered) return deny("RECIPIENT_NOT_REGISTERED");
        const firstReview = record.data.feedbackCount === 0n && record.data.score === 0 && quote.payTo === this.trustedUnratedRecipient;
        if (!firstReview && record.data.score < policy.minReputationScore) return deny("REPUTATION_BELOW_MINIMUM");
      } catch {
        return deny("REPUTATION_UNAVAILABLE");
      }
      if (policy.blockedRecipients.includes(quote.payTo)) return deny("RECIPIENT_BLOCKED");
    }

    const rejection = this.ledger.reserve(attempt.data, amount, this.hourlyCap, this.dailyCap);
    if (rejection) return deny(rejection);
    return { allowed: true, quote: Object.freeze(quote) };
  }

  blockRecipient(input: string): void {
    const address = AddressSchema.parse(input);
    if (!this.policy.blockedRecipients.includes(address)) this.policy.blockedRecipients.push(address);
  }

  bindSigningNonce(quote: Readonly<PaymentQuote>, attempt: SpendAttempt): PolicyRejection | null {
    if (this.policy.blockedRecipients.includes(quote.payTo)) return "RECIPIENT_BLOCKED";
    return this.ledger.bindNonce(attempt);
  }
}
