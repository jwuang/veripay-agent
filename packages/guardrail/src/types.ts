import { Bytes32Schema, RequestIdSchema, type Address, type PaymentQuote } from "@veripay/shared";
import { z } from "zod";

export const SpendAttemptSchema = z.strictObject({
  requestId: RequestIdSchema,
  nonce: Bytes32Schema.optional(),
});

export const ReputationRecordSchema = z.discriminatedUnion("registered", [
  z.object({ registered: z.literal(false) }),
  z.object({ registered: z.literal(true), score: z.number().min(0).max(100), feedbackCount: z.bigint().nonnegative().optional() }),
]);

export type SpendAttempt = z.infer<typeof SpendAttemptSchema>;
export type ReputationRecord = z.infer<typeof ReputationRecordSchema>;
export type ReputationLookup = (network: string, recipient: Address) => Promise<ReputationRecord>;

export type SpendRejection =
  | "INVALID_RESERVATION"
  | "REQUEST_REPLAY"
  | "NONCE_REPLAY"
  | "CLOCK_UNAVAILABLE"
  | "HOURLY_BUDGET_EXCEEDED"
  | "DAILY_BUDGET_EXCEEDED";

export type PolicyRejection =
  | SpendRejection
  | "INVALID_QUOTE"
  | "INVALID_ATTEMPT"
  | "NETWORK_NOT_ALLOWED"
  | "ASSET_NOT_ALLOWED"
  | "RECIPIENT_BLOCKED"
  | "RECIPIENT_NOT_ALLOWED"
  | "SINGLE_REQUEST_BUDGET_EXCEEDED"
  | "REPUTATION_UNAVAILABLE"
  | "RECIPIENT_NOT_REGISTERED"
  | "REPUTATION_BELOW_MINIMUM";

export type PolicyDecision =
  | { allowed: true; quote: Readonly<PaymentQuote> }
  | { allowed: false; reason: PolicyRejection };
