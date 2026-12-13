import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, decodeFunctionData, http, keccak256, parseAbi, parseEventLogs } from "viem";
import { baseSepolia } from "viem/chains";
import { z } from "zod";
import { hookAbi, validationAbi } from "./chain.js";
import { AddressSchema, Bytes32Schema } from "./index.js";
import { repoRoot } from "./runtime.js";

const contracts = join(repoRoot, "contracts");
const evidence = z.object({
  chainId: z.literal(baseSepolia.id),
  providerAgentId: z.number().int().positive(),
  providerWallet: AddressSchema,
  validationRegistry: AddressSchema,
  zkValidationHook: AddressSchema,
  halo2Verifier: AddressSchema,
  verifierSourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  verifierDeploymentTx: Bytes32Schema,
  verificationTx: Bytes32Schema,
  requestHash: Bytes32Schema,
  gasUsed: z.string().regex(/^[1-9][0-9]*$/),
  verifierGas: z.string().regex(/^[1-9][0-9]*$/),
}).parse(JSON.parse(readFileSync(join(contracts, "deployments/base-sepolia.json"), "utf8")));

const source = readFileSync(join(contracts, "src/Halo2Verifier.sol"));
assert.equal(createHash("sha256").update(source).digest("hex"), evidence.verifierSourceSha256);
const client = createPublicClient({ chain: baseSepolia, transport: http("https://sepolia.base.org") });
assert.equal(await client.getChainId(), evidence.chainId);
const [deployment, receipt, transaction] = await Promise.all([
  client.getTransactionReceipt({ hash: evidence.verifierDeploymentTx }),
  client.getTransactionReceipt({ hash: evidence.verificationTx }),
  client.getTransaction({ hash: evidence.verificationTx }),
]);
for (const mined of [deployment, receipt]) {
  assert.equal(mined.status, "success");
  assert.equal(mined.from.toLowerCase(), evidence.providerWallet);
}
assert.equal(deployment.contractAddress?.toLowerCase(), evidence.halo2Verifier);
assert.equal(receipt.to?.toLowerCase(), evidence.zkValidationHook);
assert.equal(receipt.gasUsed, BigInt(evidence.gasUsed));
const { args: [agentId, digest, packet] } = decodeFunctionData({ abi: hookAbi, data: transaction.input });
assert.equal(agentId, BigInt(evidence.providerAgentId));
assert.equal(digest, evidence.requestHash);
assert.equal(keccak256(packet), digest);

const logs = receipt.logs.filter(log => log.address.toLowerCase() === evidence.validationRegistry);
const recorded = parseEventLogs({ abi: validationAbi, eventName: "ValidationRecorded", logs });
const details = parseEventLogs({ abi: validationAbi, eventName: "ValidationEvidence", logs });
assert.equal(recorded.length, 1);
assert.equal(details.length, 1);
const gas = BigInt(evidence.verifierGas);
assert(gas > 100_000n && gas <= receipt.gasUsed);
assert.deepEqual(recorded[0].args, { agentId, requestHash: digest, valid: true, gasUsed: gas });
assert.equal(details[0].args.agentId, agentId);
assert.equal(details[0].args.requestHash, digest);
assert.equal(details[0].args.validator.toLowerCase(), evidence.providerWallet);
assert.equal(details[0].args.calldataHash, digest);

const verifier = await client.readContract({ address: evidence.zkValidationHook,
  abi: parseAbi(["function verifier() view returns (address)"]), functionName: "verifier" });
assert.equal(verifier.toLowerCase(), evidence.halo2Verifier);
const result = await client.readContract({ address: evidence.validationRegistry, abi: validationAbi,
  functionName: "validations", args: [agentId, evidence.providerWallet, digest] });
assert.deepEqual(result, [true, true, gas, digest]);
console.log(`Base Sepolia ${evidence.chainId}: block ${receipt.blockNumber}, agent ${agentId}, valid=true`);
console.log(`Gas: ${receipt.gasUsed} receipt, ${gas} verifier. Read-only verification passed.`);
