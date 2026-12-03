import { z } from "zod";

const networkSchema = z.string().regex(/^eip155:[1-9][0-9]{0,31}$/u);
const uint256Max = (1n << 256n) - 1n;
const amountSchema = z.string().refine(
  (value) => /^[1-9][0-9]{0,77}$/u.test(value) && BigInt(value) <= uint256Max,
  "Expected a positive uint256 in atomic token units",
);
const budgetSchema = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).refine(
  (value) => /^[0-9]+(?:\.[0-9]{1,6})?$/u.test(String(value)),
  "Expected at most six decimal places",
);
const probabilitySchema = z.number().min(0).max(1);
const hexDataSchema = z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/u);

export const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/u)
  .refine((value) => !/^0x0{40}$/u.test(value), "Expected a non-zero EVM address")
  .transform((value) => value.toLowerCase() as `0x${string}`);
export const Bytes32Schema = z.string().regex(/^0x[0-9a-fA-F]{64}$/u)
  .transform((value) => value.toLowerCase() as `0x${string}`);
export const RequestIdSchema = z.uuidv4().transform((value) => value.toLowerCase());

export const PolicyConfigSchema = z.strictObject({
  allowedNetworks: z.array(networkSchema),
  allowedAssets: z.array(AddressSchema),
  allowedRecipients: z.array(AddressSchema).optional(),
  blockedRecipients: z.array(AddressSchema),
  requireErc8004Registration: z.boolean(),
  minReputationScore: z.number().min(0).max(100),
  maxSingleRequestUsd: budgetSchema,
  maxHourlySpendUsd: budgetSchema,
  maxDailySpendUsd: budgetSchema,
  requireZkVerification: z.boolean(),
  enablePromptFirewall: z.boolean(),
});

export const RiskRequestSchema = z.strictObject({
  walletAddress: AddressSchema,
  features: z.array(probabilitySchema).length(12),
  requireZkProof: z.boolean(),
});

const predictionSchema = z.object({
  riskClass: z.union([z.literal(0), z.literal(1)]),
  riskLabel: z.enum(["LOW_RISK", "HIGH_RISK"]),
  probabilities: z.tuple([probabilitySchema, probabilitySchema]).refine(
    ([low, high]) => Math.abs(low + high - 1) <= 1e-6,
    "Probabilities must sum to one",
  ),
}).refine(
  ({ riskClass, riskLabel }) => riskLabel === (riskClass === 0 ? "LOW_RISK" : "HIGH_RISK"),
  "Risk label must match the predicted class",
);

export const RiskResponseSchema = z.object({
  requestId: RequestIdSchema,
  agentId: z.int().positive(),
  prediction: predictionSchema,
  zk: z.object({
    modelCommitment: Bytes32Schema,
    proofHex: hexDataSchema,
    calldataHex: hexDataSchema,
    publicInstances: z.array(z.string().min(1)),
    provingTimeMs: z.number().nonnegative(),
  }),
  settlementTxHash: Bytes32Schema,
  advisoryNote: z.string(),
});

// This is the policy-relevant projection of an x402 v2 accept entry, not the full wire schema.
export const PaymentQuoteSchema = z.object({
  scheme: z.literal("exact"),
  network: networkSchema,
  payTo: AddressSchema,
  amount: amountSchema,
  asset: AddressSchema,
});

export type Address = z.infer<typeof AddressSchema>;
export type Bytes32 = z.infer<typeof Bytes32Schema>;
export type PolicyConfig = z.infer<typeof PolicyConfigSchema>;
export type RiskRequest = z.infer<typeof RiskRequestSchema>;
export type RiskResponse = z.infer<typeof RiskResponseSchema>;
export type PaymentQuote = z.infer<typeof PaymentQuoteSchema>;
