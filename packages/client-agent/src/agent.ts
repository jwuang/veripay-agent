import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { hashTypedData, keccak256, parseEventLogs, stringToHex, toFunctionSelector, type Address, type Hash } from "viem";
import { guardedX402Fetch, PolicyEngine, SqliteLedger, type PaidContext } from "@veripay/guardrail";
import { Bytes32Schema, type RiskRequest, type RiskResponse } from "@veripay/shared";
import { hookAbi, identityAbi, reputationAbi, tokenAbi, validationAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, repoRoot, type Runtime } from "@veripay/shared/runtime";

export const exampleFeatures = [0.42, 0.85, 0.12, 0, 0.67, 0.31, 0.90, 0.15, 0.05, 0.44, 0.23, 0.78];
export type Scenario = "overcharge" | "fake_proof" | "prompt_injection";
export type Evidence = {
  http: number[]; signatures: number; reputationBefore?: number; settlementGas?: number; validationGas?: number;
  verifierGas?: number; feedbackGas?: number; nativeValid?: boolean; onchainValid?: boolean; reportedProveMs?: number;
  requestHash?: Hash; paymentRef?: Hash; validationTx?: Hash; feedbackTx?: Hash;
  firewallRules?: string[];
};

type ConfirmedCharge = { requestId: string; amount: string; settlementTx: Hash };

export class SettledRequestError extends Error {
  readonly code = "SETTLED_INCOMPLETE";
  constructor(readonly charge: ConfirmedCharge, readonly evidence: Readonly<Evidence>, cause: unknown) {
    super("Payment settled but the request did not complete. Check the receipt before retrying.", { cause });
    this.name = "SettledRequestError";
  }
}

export type TimedStep = "discovery" | "policyLookup" | "policyTotal" | "onchainVerify";
export async function createAgent(runtime: Runtime, selected?: Address, options: {
  sepoliaDemoRecipient?: Address;
  maxHourlySpendUsd?: number; observe?: (step: TimedStep, ms: number) => void;
} = {}) {
  const reader = await chainReader(runtime);
  const wallet = await chainWallet(runtime, "client", selected);
  const payer = wallet.account.address;
  const provider = runtime.manifest;
  const id = BigInt(provider.providerAgentId);
  const demoRecipient = options.sepoliaDemoRecipient;
  if (demoRecipient && (runtime.mode !== "base-sepolia" || runtime.chain.id !== 84532 ||
      demoRecipient !== provider.providerWallet || demoRecipient === payer.toLowerCase())) {
    throw new Error("Invalid testnet recipient");
  }
  const ledger = new SqliteLedger(process.env.VERIPAY_LEDGER_DIR || join(repoRoot, ".veripay", "ledger"),
    { network: runtime.network, asset: runtime.asset, payer, payTo: provider.providerWallet });
  const denied = join(process.env.DENYLIST_DIR || join(repoRoot, ".cache", "denylist"),
    runtime.network.replace(":", "-"), provider.identityRegistry, payer.toLowerCase(), provider.providerWallet);
  async function discover(recipient: Address) {
    const [agentId, , exists] = await reader.readContract({ address: provider.identityRegistry, abi: identityAbi,
      functionName: "getAgentByWallet", args: [recipient] });
    if (!exists || agentId !== id) return { registered: false as const };
    const [feedbackCount, score] = await reader.readContract({ address: provider.reputationRegistry, abi: reputationAbi,
      functionName: "getReputationSummary", args: [agentId] });
    return { registered: true as const, score: Number(score), feedbackCount };
  }
  const policy = new PolicyEngine({
    allowedNetworks: [runtime.network], allowedAssets: [runtime.asset], allowedRecipients: [provider.providerWallet],
    blockedRecipients: [], requireErc8004Registration: true,
    minReputationScore: Number(process.env.MIN_REPUTATION_SCORE || 60),
    maxSingleRequestUsd: demoRecipient ? 0.01 : 0.05, maxHourlySpendUsd: options.maxHourlySpendUsd ?? 0.5, maxDailySpendUsd: 2,
    requireZkVerification: true, enablePromptFirewall: true,
  }, { ledger, trustedUnratedRecipient: runtime.mode === "local" ? provider.providerWallet : demoRecipient, lookupReputation: async (_network, recipient) => {
    const start = performance.now();
    const found = await discover(recipient);
    options.observe?.("policyLookup", performance.now() - start);
    if (statSync(denied, { throwIfNoEntry: false })) policy.blockRecipient(provider.providerWallet);
    return found;
  } });
  async function mined(hash: Hash) {
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== "success") throw new Error("On-chain transaction reverted: " + hash);
    return receipt;
  }
  async function reconcile(requestId: string, hash: Hash) {
    const record = ledger.get(requestId);
    if (!record?.nonce || !record.fromBlock) throw new Error("No signed attempt to reconcile");
    const receipt = await mined(hash);
    const logs = receipt.logs.filter(log => log.address.toLowerCase() === runtime.asset);
    const transfers = parseEventLogs({ abi: tokenAbi, logs, eventName: "Transfer" }).filter(({ args }) =>
      args.from.toLowerCase() === payer.toLowerCase() && args.to.toLowerCase() === record.payTo &&
      args.value === BigInt(record.amount));
    const used = parseEventLogs({ abi: tokenAbi, logs, eventName: "AuthorizationUsed" }).filter(({ args }) =>
      args.authorizer.toLowerCase() === payer.toLowerCase() && args.nonce === record.nonce);
    if (receipt.blockNumber < BigInt(record.fromBlock) || transfers.length !== 1 || used.length !== 1) {
      throw new Error("Settlement did not consume this authorized transfer");
    }
    ledger.confirm(requestId, record.nonce, hash, Number(receipt.gasUsed));
    return receipt;
  }
  return {
    payer,
    history: () => ledger.history(),
    payment: (requestId: string) => ledger.get(requestId),
    async recover(requestId: string, transaction?: Hash) {
      const record = ledger.get(requestId);
      if (!record) throw new Error("Unknown payment request");
      if (record.settlementTx && transaction && record.settlementTx !== transaction) {
        throw new Error("Different transaction already recorded");
      }
      if (record.status !== "UNCONFIRMED" || !record.nonce || record.fromBlock === null) return record;
      let hash = transaction && Bytes32Schema.parse(transaction);
      if (!hash) {
        const fromBlock = BigInt(record.fromBlock);
        const head = await reader.getBlockNumber({ cacheTime: 0 });
        if (head < fromBlock) throw new Error("Chain head is behind the signing block");
        const matches = await reader.getContractEvents({ address: runtime.asset, abi: tokenAbi,
          eventName: "AuthorizationUsed", args: { authorizer: payer, nonce: record.nonce }, strict: true,
          fromBlock, toBlock: head > fromBlock + 1999n ? fromBlock + 1999n : head });
        if (!matches.length) return record;
        if (matches.length !== 1) throw new Error("Ambiguous authorization receipts");
        hash = matches[0].transactionHash;
      }
      await reconcile(requestId, hash);
      return ledger.get(requestId)!;
    },
    async run(request: RiskRequest, scenario?: Scenario, requestId: string = randomUUID()) {
      const evidence: Evidence = { http: [], signatures: 0 };
      const discoveryStart = performance.now();
      if (runtime.mode === "local") {
        const registry = { address: provider.reputationRegistry, abi: reputationAbi };
        const [token, identity] = await Promise.all([
          reader.readContract({ ...registry, functionName: "paymentToken" }),
          reader.readContract({ ...registry, functionName: "identity" }),
        ]);
        if (token.toLowerCase() !== runtime.asset || identity.toLowerCase() !== provider.identityRegistry) {
          throw new Error("Reputation registry does not match the payment deployment");
        }
      }
      const found = await discover(provider.providerWallet);
      options.observe?.("discovery", performance.now() - discoveryStart);
      if (!found.registered) throw new Error("Provider identity does not match the deployment");
      evidence.reputationBefore = found.score;
      if (statSync(denied, { throwIfNoEntry: false })) policy.blockRecipient(provider.providerWallet);
      const url = new URL("/api/v1/risk-score", runtime.gatewayUrl);
      if (scenario) {
        if (runtime.mode !== "local") throw new Error("Scenarios require local mode");
        url.searchParams.set("attack", scenario);
      }

      let charge: ConfirmedCharge | undefined;
      let authorizationDigest: Hash | undefined;
      async function confirmSettlement(payment: PaidContext) {
        const receipt = await reconcile(payment.requestId, payment.txHash);
        evidence.settlementGas = Number(receipt.gasUsed);
        charge = { requestId: payment.requestId, amount: payment.quote.amount, settlementTx: payment.txHash };
        if (runtime.mode !== "local") return;
        const records = parseEventLogs({ abi: tokenAbi, eventName: "PaymentRecorded",
          logs: receipt.logs.filter(log => log.address.toLowerCase() === runtime.asset) });
        const record = records[0]?.args;
        if (records.length !== 1 || !record || record.paymentRef !== authorizationDigest || record.agentId !== id ||
            record.payer.toLowerCase() !== payer.toLowerCase() || record.payee.toLowerCase() !== payment.quote.payTo ||
            record.amount !== BigInt(payment.quote.amount) || record.nonce !== payment.nonce) {
          throw new Error("Missing or mismatched agent payment evidence");
        }
        evidence.paymentRef = record.paymentRef;
      }

      async function verifyProof(payment: PaidContext, data: RiskResponse) {
        const { prediction, zk } = data;
        const check = await fetch(new URL("/verify", runtime.zkUrl), { method: "POST", redirect: "error",
          headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000),
          body: JSON.stringify({ features: payment.request.features, prediction, zk }),
        });
        if (check.status === 422) evidence.nativeValid = false;
        else {
          if (!check.ok) throw new Error("Trusted EZKL verifier unavailable");
          const verdict = await check.json();
          if (typeof verdict.verified !== "boolean") throw new Error("Invalid trusted verifier response");
          evidence.nativeValid = verdict.verified;
        }
        evidence.reportedProveMs = zk.provingTimeMs;
        if (!zk.calldataHex.startsWith(toFunctionSelector("verifyProof(bytes,uint256[])"))) return false;
        const calldata = zk.calldataHex as Hash;
        const digest = keccak256(calldata);
        const requestHash = keccak256(stringToHex(JSON.stringify([runtime.network, provider.identityRegistry,
          provider.providerAgentId, payer.toLowerCase(), payment.quote.payTo, payment.requestId, payment.request.walletAddress,
          payment.request.features, payment.request.requireZkProof, payment.txHash, digest])));
        // A short gas limit could let the Hook record a failed subcall even for a valid proof.
        const verifyStart = performance.now();
        const hash = await wallet.writeContract({ address: provider.zkValidationHook, abi: hookAbi, functionName: "verifyAndRecord",
          args: [id, requestHash, calldata], gas: 2_000_000n });
        const receipt = await mined(hash);
        const [exists, valid, verificationGas, recordedDigest] = await reader.readContract({
          address: provider.validationRegistry, abi: validationAbi, functionName: "validations", args: [id, payer, requestHash],
          blockNumber: receipt.blockNumber,
        });
        options.observe?.("onchainVerify", performance.now() - verifyStart);
        if (!exists || recordedDigest !== digest) throw new Error("Validation record mismatch");
        Object.assign(evidence, { requestHash, validationTx: hash, onchainValid: valid,
          verifierGas: Number(verificationGas), validationGas: Number(receipt.gasUsed) });
        return evidence.nativeValid === true && valid;
      }

      try {
        const result = await guardedX402Fetch(url.href, request, {
          policy, expectedAmount: demoRecipient ? "10000" : undefined, network: runtime.network, asset: runtime.asset, domainName: runtime.domainName, agentId: provider.providerAgentId,
          signer: { address: payer, signTypedData: async (message) => {
            authorizationDigest = hashTypedData(message as Parameters<typeof hashTypedData>[0]);
            ledger.startSigning(requestId, await reader.getBlockNumber({ cacheTime: 0 }));
            const signed = await wallet.signTypedData(message as Parameters<typeof wallet.signTypedData>[0]);
            evidence.signatures++;
            return signed;
          } },
          onPolicyEvaluated: (ms) => options.observe?.("policyTotal", ms),
          onFirewallHit: (field, triggers) => {
            (evidence.firewallRules ??= []).push(...triggers.map(trigger => field + "/" + trigger));
          },
          onResponse: (status) => evidence.http.push(status), confirmSettlement, verifyProof,
        }, requestId);
        if (result.status !== "blocked") {
          if (result.status === "rejected") {
            policy.blockRecipient(result.payment.quote.payTo);
            mkdirSync(denied, { recursive: true });
          }
          const positive = result.status === "accepted";
          const score = positive ? 100 : 0;
          const tag = result.status === "accepted" ? "verified" : result.reason;
          if (runtime.mode === "local") {
            const ref = evidence.paymentRef;
            if (!ref) throw new Error("Cannot rate without a verified payment");
            const feedback = await wallet.writeContract({ address: provider.reputationRegistry, abi: reputationAbi,
              functionName: "submitFeedback", args: [id, score, tag, ref] });
            const receipt = await mined(feedback);
            const events = parseEventLogs({ abi: reputationAbi, eventName: "FeedbackSubmitted",
              logs: receipt.logs.filter(log => log.address.toLowerCase() === provider.reputationRegistry) });
            const rating = events[0]?.args;
            if (events.length !== 1 || !rating || rating.agentId !== id || rating.paymentRef !== ref ||
                rating.reviewer.toLowerCase() !== payer.toLowerCase() || rating.score !== score || rating.tag !== tag) {
              throw new Error("Feedback receipt does not match the paid decision");
            }
            evidence.feedbackGas = Number(receipt.gasUsed);
            evidence.feedbackTx = feedback;
          }
          ledger.finish(requestId, result.payment.txHash, positive ? "ACCEPTED" : "REJECTED",
            result.status === "accepted" ? "VERIFIED" : result.reason, evidence.feedbackTx ?? null);
        }
        return { result, evidence };
      } catch (error) {
        if (!charge) throw error;
        throw new SettledRequestError(charge, evidence, error);
      }
    },
  };
}

export { escrowCases, price as escrowPrice, runEscrowTrial, type EscrowCase } from "./escrowTrial.js";
export { openEscrow } from "./escrowRecovery.js";
