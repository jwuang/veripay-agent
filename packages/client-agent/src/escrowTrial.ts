import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  concatHex, createTestClient, decodeFunctionData, http, keccak256, parseAbi, parseEventLogs,
  stringToHex, toHex, type Address, type Hash, type Hex,
} from "viem";
import { RiskRequestSchema } from "@veripay/shared";
import { chainReader, chainWallet, type Runtime, repoRoot } from "@veripay/shared/runtime";
import { identityAbi, reputationAbi, tokenAbi, validationAbi } from "@veripay/shared/chain";
import { PolicyEngine } from "@veripay/guardrail";

const escrowAbi = parseAbi([
  "function fund(bytes32 requestId,uint256 agentId,address provider,uint256 amount,uint256 deadline,bytes32 inputsHash) returns (bytes32)",
  "function submit(bytes32 orderId,bytes proof,uint256[] instances)",
  "function refundExpired(bytes32 orderId)",
  "function hook() view returns (address)",
  "function token() view returns (address)",
  "event Funded(bytes32 indexed orderId,address indexed buyer,address indexed provider,uint256 agentId,uint256 amount,uint256 deadline,bytes32 inputsHash)",
  "event Resolved(bytes32 indexed orderId,uint8 status,address indexed recipient,uint256 amount)",
  "event Prediction(bytes32 indexed orderId,uint256 lowLogit,uint256 highLogit)",
]);
const verifierAbi = parseAbi(["function verifyProof(bytes proof,uint256[] instances) returns (bool)"]);
const approveAbi = parseAbi(["function approve(address spender,uint256 amount) returns (bool)"]);
export const escrowCases = { valid: 2, mutated: 3, unrelated: 4, timeout: 5 } as const;
export type EscrowCase = keyof typeof escrowCases;
export const price = 10_000n;

export async function runEscrowTrial(runtime: Runtime, scenario: EscrowCase, requestId: string,
  input: number[], replacement = 0.25, options: { buyer?: Address; deadlineOffsetSeconds?: bigint } = {}) {
  const expected = escrowCases[scenario];
  assert(runtime.mode === "local" && runtime.chain.id === 31337);
  const reader = await chainReader(runtime);
  assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
  const chain = createTestClient({ chain: runtime.chain, mode: "anvil", transport: http(runtime.rpc) });
  const { manifest, asset } = runtime;
  const escrow = manifest.riskEscrow;
  assert(escrow, "Run pnpm run demo:escrow to deploy the local escrow");
  const buyerWallet = await chainWallet(runtime, "client", options.buyer);
  const providerWallet = await chainWallet(runtime, "client", manifest.providerWallet);
  const buyer = buyerWallet.account.address;
  const provider = providerWallet.account.address;
  const agentId = BigInt(manifest.providerAgentId);
  assert.notEqual(buyer.toLowerCase(), provider.toLowerCase());
  assert.equal((await reader.readContract({ address: escrow, abi: escrowAbi, functionName: "token" })).toLowerCase(), asset);
  assert.equal((await reader.readContract({ address: escrow, abi: escrowAbi, functionName: "hook" })).toLowerCase(), manifest.zkValidationHook);
  const source = readFileSync(join(repoRoot, "contracts/src/Halo2Verifier.sol"));
  const model = createHash("sha256").update(source).digest("hex");
  const settings = JSON.parse(readFileSync(join(repoRoot, "zkml-service/artifacts/by-verifier", model, "settings.json"), "utf8"));
  const [scale] = settings.model_input_scales;
  assert(Number.isInteger(scale) && scale >= 2 && scale <= 30);
  const features = RiskRequestSchema.parse({ walletAddress: buyer, features: input, requireZkProof: true }).features;
  const inputsHash = keccak256(concatHex(features.map(value => toHex(BigInt(value * 2 ** scale), { size: 32 }))));
  const policy = new PolicyEngine({
    allowedNetworks: [runtime.network], allowedAssets: [asset], allowedRecipients: [provider], blockedRecipients: [],
    maxSingleRequestUsd: 0.05, maxHourlySpendUsd: 0.5, maxDailySpendUsd: 2,
    requireErc8004Registration: true, minReputationScore: 60, requireZkVerification: true, enablePromptFirewall: true,
  }, {
    trustedUnratedRecipient: manifest.providerWallet,
    async lookupReputation(_network, recipient) {
      const [registeredId, , exists] = await reader.readContract({ address: manifest.identityRegistry,
        abi: identityAbi, functionName: "getAgentByWallet", args: [recipient] });
      if (!exists || registeredId !== agentId) return { registered: false };
      const [feedbackCount, score] = await reader.readContract({ address: manifest.reputationRegistry,
        abi: reputationAbi, functionName: "getReputationSummary", args: [agentId] });
      return { registered: true, score: Number(score), feedbackCount };
    },
  });

  async function mined(hash: Hash) {
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
    assert.equal(receipt.status, "success");
    return receipt;
  }
  const balance = (account: Address) => reader.readContract({ address: asset, abi: tokenAbi, functionName: "balanceOf", args: [account] });
  const balances = () => Promise.all([balance(buyer), balance(escrow), balance(provider)]);
  async function post(endpoint: string, payload: unknown) {
    const response = await fetch(new URL(endpoint, runtime.zkUrl), { method: "POST", redirect: "error",
      headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(120_000), body: JSON.stringify(payload) });
    assert.equal(response.status, 200);
    return response.json();
  }

  const decision = await policy.evaluate({ scheme: "exact", network: runtime.network, asset, payTo: provider, amount: String(price) }, { requestId });
  assert(decision.allowed);
  const [initial, held, earned] = await balances();
  assert.equal(held, 0n);
  const approval = await mined(await buyerWallet.writeContract({ address: asset, abi: approveAbi, functionName: "approve", args: [escrow, price] }));
  const deadline = (await reader.getBlock()).timestamp + (options.deadlineOffsetSeconds ?? 300n);
  const deposit = await mined(await buyerWallet.writeContract({ address: escrow, abi: escrowAbi, functionName: "fund",
    args: [keccak256(stringToHex(requestId)), agentId, provider, price, deadline, inputsHash] }));
  const [funded] = parseEventLogs({ abi: escrowAbi, eventName: "Funded", logs: deposit.logs });
  const { orderId } = funded.args;
  assert.equal(funded.args.inputsHash, inputsHash);
  assert.deepEqual(await balances(), [initial - price, price, earned]);
  let resolution: Hash;
  let packet: Hex | undefined;
  let outputs: readonly bigint[] = [];
  if (scenario === "timeout") {
    await chain.setNextBlockTimestamp({ timestamp: deadline });
    resolution = await buyerWallet.writeContract({ address: escrow, abi: escrowAbi, functionName: "refundExpired",
      args: [orderId], gas: 200_000n });
  } else {
    const supplied = scenario === "unrelated" ? [replacement, ...features.slice(1)] : features;
    const delivered = await post("/infer-and-prove", { features: supplied, tamper_proof: scenario === "mutated" });
    assert.equal(delivered.zk.modelCommitment, "0x" + model);
    assert.equal((await post("/verify", { features: supplied, ...delivered })).verified, scenario !== "mutated");
    if (scenario === "unrelated") assert.equal((await post("/verify", { features, ...delivered })).verified, false);
    packet = delivered.zk.calldataHex as Hex;
    const { args: [proof, instances] } = decodeFunctionData({ abi: verifierAbi, data: packet });
    assert.equal(instances.length, 14);
    outputs = instances.slice(12);
    resolution = await providerWallet.writeContract({ address: escrow, abi: escrowAbi, functionName: "submit",
      args: [orderId, proof, instances], gas: 2_000_000n });
  }
  const receipt = await mined(resolution);
  const [event] = parseEventLogs({ abi: escrowAbi, eventName: "Resolved", logs: receipt.logs });
  assert.equal(event.args.orderId, orderId);
  assert.equal(event.args.status, expected);
  assert.equal(event.args.amount, price);
  const paid = scenario === "valid";
  assert.equal(event.args.recipient.toLowerCase(), (paid ? provider : buyer).toLowerCase());
  const predictions = parseEventLogs({ abi: escrowAbi, eventName: "Prediction", logs: receipt.logs });
  assert.equal(predictions.length, paid ? 1 : 0);
  if (paid) assert.deepEqual(predictions[0].args, { orderId, lowLogit: outputs[0], highLogit: outputs[1] });
  const [exists, valid, verifierGas, digest]: readonly [boolean, boolean, bigint, Hash] =
    await reader.readContract({ address: manifest.validationRegistry,
    abi: validationAbi, functionName: "validations", args: [agentId, escrow, orderId], blockNumber: receipt.blockNumber });
  assert.equal(exists, paid || scenario === "mutated");
  assert.equal(valid, paid);
  if (exists) assert.equal(digest, keccak256(packet!));
  if (paid) assert(verifierGas > 100_000n);
  const after = await balances();
  const transfer = paid ? price : 0n;
  assert.deepEqual(after, [initial - transfer, 0n, earned + transfer]);
  return { scenario, orderId, approval: approval.transactionHash, funding: deposit.transactionHash,
    status: (paid ? "released" : "refunded") as "released" | "refunded",
    approvalGas: Number(approval.gasUsed), fundingGas: Number(deposit.gasUsed), resolutionGas: Number(receipt.gasUsed),
    verifierGas: Number(verifierGas), resolution, balanceDelta: [after[0] - initial, after[1], after[2] - earned].map(String) };
}
