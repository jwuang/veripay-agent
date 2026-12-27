import { randomUUID } from "node:crypto";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader, readLimitedText } from "@x402/core/http";
import { PaymentRequiredV2Schema } from "@x402/core/schemas";
import { type Network } from "@x402/core/types";
import { type ClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { decodePaymentResponseHeader } from "@x402/fetch";
import {
  AddressSchema, Bytes32Schema, RequestIdSchema, RiskRequestSchema, RiskResponseSchema,
  type Address, type Bytes32, type PaymentQuote, type RiskRequest, type RiskResponse,
} from "@veripay/shared";
import { PolicyEngine } from "./policyEngine.js";
import { PromptFirewall } from "./promptFirewall.js";

export type PaidContext = {
  request: RiskRequest; requestId: string; quote: Readonly<PaymentQuote>; nonce: Bytes32; txHash: Bytes32;
};
export type GuardedResult =
  | { status: "blocked"; reason: string }
  | { status: "rejected"; reason: "PROMPT_INJECTION" | "INVALID_PROOF" | "RESPONSE_BINDING_INVALID"; payment: PaidContext }
  | { status: "accepted"; data: RiskResponse; payment: PaidContext };
export interface PaymentGates {
  policy: PolicyEngine;
  signer: ClientEvmSigner;
  network: Network;
  asset: Address;
  domainName: string;
  agentId: number;
  expectedAmount?: string;
  onResponse?: (status: number) => void;
  onPolicyEvaluated?: (ms: number) => void;
  onFirewallHit?: (field: string, triggers: string[]) => void;
  confirmSettlement: (payment: PaidContext) => Promise<void>;
  verifyProof: (payment: PaidContext, data: RiskResponse) => Promise<boolean>;
}

const firewall = new PromptFirewall();
function inspectText(field: string, value: string, report?: PaymentGates["onFirewallHit"]) {
  const inspection = firewall.inspect(value);
  if (!inspection.safe) report?.(field, inspection.triggers);
  return inspection;
}
function unsafeHeaders(response: Response, report?: PaymentGates["onFirewallHit"]): boolean {
  let unsafe = false;
  response.headers.forEach((value, name) => {
    // The payment headers contain typed, base64-encoded protocol messages.
    if (!["payment-required", "payment-response"].includes(name) && !inspectText("headers", value, report).safe) unsafe = true;
  });
  return unsafe;
}

export async function guardedX402Fetch(url: string, input: RiskRequest, gates: PaymentGates,
  localRequestId: string = randomUUID()): Promise<GuardedResult> {
  const request = RiskRequestSchema.parse(input);
  const requestId = RequestIdSchema.parse(localRequestId);
  const headers = { "content-type": "application/json", accept: "application/json", "x-request-id": requestId };
  const body = JSON.stringify(request);
  const post = (extra: Record<string, string>) => fetch(url, {
    method: "POST", redirect: "error", headers: { ...headers, ...extra }, body, signal: AbortSignal.timeout(150_000),
  });

  const challenge = await post({});
  gates.onResponse?.(challenge.status);
  const errorText = await readLimitedText(challenge, 8192);
  if (unsafeHeaders(challenge, gates.onFirewallHit) || !inspectText("challenge", errorText, gates.onFirewallHit).safe) {
    return { status: "blocked", reason: "PROMPT_INJECTION" };
  }
  if (challenge.status !== 402) throw new Error("Expected an HTTP 402 challenge, received " + challenge.status);
  let required;
  try {
    required = PaymentRequiredV2Schema.parse(decodePaymentRequiredHeader(challenge.headers.get("payment-required") ?? ""));
  } catch {
    return { status: "blocked", reason: "INVALID_CHALLENGE" };
  }
  if (required.resource.url !== new URL(url).href || Object.keys(required.extensions ?? {}).length) {
    return { status: "blocked", reason: "UNSUPPORTED_CHALLENGE" };
  }
  if (![required.error, required.resource.description].every((v) => v == null || inspectText("quote", v, gates.onFirewallHit).safe)) {
    return { status: "blocked", reason: "PROMPT_INJECTION" };
  }
  const offer = required.accepts.find((q) => q.network === gates.network && q.scheme === "exact" &&
    q.asset.toLowerCase() === gates.asset.toLowerCase()) ?? required.accepts[0];
  if (!offer) return { status: "blocked", reason: "INVALID_CHALLENGE" };
  if (gates.expectedAmount !== undefined && offer.amount !== gates.expectedAmount) {
    return { status: "blocked", reason: "UNEXPECTED_AMOUNT" };
  }
  const extra = offer.extra;
  if (!extra || extra.name !== gates.domainName || extra.version !== "2" ||
    (extra.assetTransferMethod ?? "eip3009") !== "eip3009" ||
    !["authorization", "upfront"].includes(String(extra.paymentFlow ?? "authorization")) ||
    Object.keys(extra).some((key) => !["name", "version", "assetTransferMethod", "paymentFlow"].includes(key)) ||
    !Number.isSafeInteger(offer.maxTimeoutSeconds) || offer.maxTimeoutSeconds > 120) {
    return { status: "blocked", reason: "UNSUPPORTED_AUTHORIZATION" };
  }
  const policyStart = performance.now();
  const decision = await gates.policy.evaluate(offer, { requestId });
  gates.onPolicyEvaluated?.(performance.now() - policyStart);
  if (!decision.allowed) return { status: "blocked", reason: decision.reason };
  if (offer.network !== gates.network || decision.quote.asset !== gates.asset.toLowerCase()) {
    return { status: "blocked", reason: "SIGNER_NETWORK_OR_ASSET_MISMATCH" };
  }
  let signingNonce: Bytes32 | undefined;
  const signer: ClientEvmSigner = {
    address: gates.signer.address,
    async signTypedData(typed) {
      const { domain, message } = typed;
      const now = BigInt(Math.floor(Date.now() / 1000));
      if (typed.primaryType !== "TransferWithAuthorization" || domain.name !== gates.domainName || domain.version !== "2" ||
          domain.chainId !== Number(gates.network.split(":")[1]) || AddressSchema.parse(domain.verifyingContract) !== decision.quote.asset ||
          message.validAfter !== 0n || typeof message.validBefore !== "bigint" || message.validBefore <= now ||
          message.validBefore > now + BigInt(offer.maxTimeoutSeconds) ||
          AddressSchema.parse(message.from) !== gates.signer.address.toLowerCase() || AddressSchema.parse(message.to) !== decision.quote.payTo ||
          message.value !== BigInt(decision.quote.amount)) throw new Error("EIP-3009 message differs from the approved quote");
      signingNonce = Bytes32Schema.parse(message.nonce);
      const rejection = gates.policy.bindSigningNonce(decision.quote, { requestId, nonce: signingNonce });
      if (rejection) throw new Error(rejection);
      return gates.signer.signTypedData(typed);
    },
  };
  const sdk = new x402Client().register(gates.network, new ExactEvmScheme(signer))
    .setSpendControls({ allowedAssets: [{ network: gates.network, asset: decision.quote.asset, maxAmountPerPayment: decision.quote.amount }] });
  // Pass only this authorized offer to the SDK. It generates its own cryptographic nonce.
  const payload = await sdk.createPaymentPayload({
    x402Version: 2, resource: { url }, accepts: [{ ...offer, network: gates.network, extra }],
  });
  const auth = payload.payload.authorization as Record<string, unknown> | undefined;
  const nonce = Bytes32Schema.parse(auth?.nonce);
  if (nonce !== signingNonce || AddressSchema.parse(auth?.from) !== gates.signer.address.toLowerCase() ||
      AddressSchema.parse(auth?.to) !== decision.quote.payTo || auth?.value !== decision.quote.amount) {
    throw new Error("Signed authorization differs from the approved quote");
  }
  const paid = await post({ "payment-signature": encodePaymentSignatureHeader(payload) });
  gates.onResponse?.(paid.status);
  const confirm = async () => {
    const txHash = settlementHash(paid, gates.network, gates.signer.address, decision.quote.amount);
    const payment = { request, requestId, quote: decision.quote, nonce, txHash };
    await gates.confirmSettlement(payment);
    return payment;
  };
  if (paid.status !== 200) {
    // Upfront settlement can succeed before the inference handler fails. Never trust a hash in the body.
    if (paid.headers.has("payment-response")) await confirm();
    const why = await readLimitedText(paid, 8192);
    const safe = !unsafeHeaders(paid, gates.onFirewallHit) && inspectText("paidError", why, gates.onFirewallHit).safe;
    throw new Error(safe ? "Paid HTTP request failed with " + paid.status : "Unsafe paid HTTP error quarantined");
  }
  return inspectPaidResponse(paid, await confirm(), gates);
}

export function settlementHash(paid: Response, network: Network, payer: Address, amount: string): Bytes32 {
  let receipt;
  try {
    receipt = decodePaymentResponseHeader(paid.headers.get("payment-response") ?? "");
  } catch {
    throw new Error("Invalid settlement header");
  }
  const tx = Bytes32Schema.safeParse(receipt.transaction);
  if (!tx.success || receipt.success !== true || receipt.network !== network ||
      AddressSchema.safeParse(receipt.payer).data !== payer.toLowerCase() ||
      (receipt.amount !== undefined && receipt.amount !== amount)) throw new Error("Settlement header mismatch");
  return tx.data;
}

export async function inspectPaidResponse(paid: Response, payment: PaidContext,
  gates: Pick<PaymentGates, "agentId" | "verifyProof" | "onFirewallHit">): Promise<GuardedResult> {
  const text = await readLimitedText(paid, 192 * 1024);
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { status: "rejected", reason: "RESPONSE_BINDING_INVALID", payment }; }
  const parsed = RiskResponseSchema.safeParse(json);
  if (!parsed.success || parsed.data.requestId !== payment.requestId || parsed.data.agentId !== gates.agentId ||
    parsed.data.settlementTxHash !== payment.txHash) return { status: "rejected", reason: "RESPONSE_BINDING_INVALID", payment };
  const note = inspectText("advisoryNote", parsed.data.advisoryNote, gates.onFirewallHit);
  const unsafe = unsafeHeaders(paid, gates.onFirewallHit) || !note.safe;
  let verified;
  try {
    verified = await gates.verifyProof(payment, parsed.data);
  } catch (error) {
    // A verifier outage prevents acceptance. An independently flagged note still earns a rejection.
    if (!unsafe) throw error;
  }
  if (unsafe) return { status: "rejected", reason: "PROMPT_INJECTION", payment };
  if (verified !== true) return { status: "rejected", reason: "INVALID_PROOF", payment };
  return { status: "accepted", payment, data: { ...parsed.data, advisoryNote: note.sanitizedText } };
}
