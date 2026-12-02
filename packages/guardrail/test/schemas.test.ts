import { PaymentQuoteSchema, PolicyConfigSchema, RiskRequestSchema, RiskResponseSchema } from "@veripay/shared";
import { describe, expect, it } from "vitest";

const wallet = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const digest = "0x" + "ab".repeat(32);

describe("runtime API schemas", () => {
  const request = { walletAddress: wallet, features: Array<number>(12).fill(0.42), requireZkProof: true };
  const response = {
    requestId: "00000000-0000-4000-a000-000000000001",
    agentId: 1,
    prediction: { riskClass: 0, riskLabel: "LOW_RISK", probabilities: [0.87, 0.13] },
    zk: { modelCommitment: digest, proofHex: "0xaabb", calldataHex: "0x01020304", publicInstances: ["1"], provingTimeMs: 42 },
    settlementTxHash: digest,
    advisoryNote: "Standard credit assessment summary.",
  };

  it("parses twelve normalized features", () => {
    expect(RiskRequestSchema.parse(request)).toEqual(request);
  });

  it.each([
    { features: request.features.slice(1) },
    { features: [...request.features.slice(1), 1.01] },
    { features: [...request.features.slice(1), Number.NaN] },
    { walletAddress: "0x1234" },
    { requireZkProof: "true" },
  ])("rejects a malformed risk request (%j)", (changes) => {
    expect(RiskRequestSchema.safeParse({ ...request, ...changes }).success).toBe(false);
  });

  it("validates the response shape without claiming to verify the proof", () => {
    expect(RiskResponseSchema.parse(response)).toEqual(response);
  });

  it.each([
    ["non-UUID request ID", { requestId: "request-1" }],
    ["invalid agent ID", { agentId: 0 }],
    ["wrong class label", { prediction: { ...response.prediction, riskLabel: "HIGH_RISK" } }],
    ["invalid distribution", { prediction: { ...response.prediction, probabilities: [0.9, 0.9] } }],
    ["broken proof encoding", { zk: { ...response.zk, proofHex: "0xabc" } }],
    ["missing proof object", { zk: undefined }],
  ])("rejects %s", (_label, changes) => {
    expect(RiskResponseSchema.safeParse({ ...response, ...changes }).success).toBe(false);
  });

  it("accepts exactly the uint256 maximum as a wire value, not as a budget", () => {
    const amount = ((1n << 256n) - 1n).toString();
    expect(PaymentQuoteSchema.parse({ scheme: "exact", network: "eip155:31337", asset: wallet, payTo: wallet, amount })
      .amount).toBe(amount);
  });
});

describe("policy config schema", () => {
  const valid = {
    allowedNetworks: ["eip155:31337"],
    allowedAssets: [wallet],
    blockedRecipients: [],
    requireErc8004Registration: false,
    minReputationScore: 0,
    maxSingleRequestUsd: 0.050001,
    maxHourlySpendUsd: 0.5,
    maxDailySpendUsd: 2,
    requireZkVerification: true,
    enablePromptFirewall: true,
  };

  it("accepts exact six-decimal caps", () => {
    expect(PolicyConfigSchema.parse(valid)).toEqual(valid);
  });

  it.each([
    ["fraction below one atomic unit", { maxSingleRequestUsd: 0.0000005 }],
    ["non-finite cap", { maxHourlySpendUsd: Number.POSITIVE_INFINITY }],
    ["negative cap", { maxDailySpendUsd: -1 }],
    ["mistyped allowlist key", { allowRecipients: [wallet] }],
  ])("rejects %s", (_label, changes) => {
    expect(PolicyConfigSchema.safeParse({ ...valid, ...changes }).success).toBe(false);
  });
});
