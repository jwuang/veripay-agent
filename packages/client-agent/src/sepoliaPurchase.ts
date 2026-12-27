import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { encodeAbiParameters, decodeFunctionData, formatEther, formatUnits, keccak256, parseAbi, parseEventLogs,
  stringToHex, type Address, type Hash } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AddressSchema, Bytes32Schema, RequestIdSchema } from "@veripay/shared";
import { chainReader, readRuntime, repoRoot } from "@veripay/shared/runtime";
import { hookAbi, identityAbi, tokenAbi, validationAbi } from "@veripay/shared/chain";
import { createGateway } from "@veripay/server-gateway";
import { createAgent, exampleFeatures } from "./agent.js";

const mode = process.argv[2];
const dir = join(repoRoot, ".veripay");
const keyPath = join(dir, "sepolia-buyer.key");
const published = join(repoRoot, "contracts/deployments/base-sepolia-payment.json");
const provider = AddressSchema.parse("0xa3062D4B26dE74D09E6665dCeb0a92d8cB7226F6");
const asset = AddressSchema.parse("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
const price = 10_000n;
const runtime = readRuntime({ skipEnvFile: mode === "--verify" });
const m = runtime.manifest;
const id = BigInt(m.providerAgentId);
const deployment = JSON.parse(readFileSync(join(repoRoot, "contracts/deployments/base-sepolia.json"), "utf8"));
const sha = createHash("sha256").update(readFileSync(join(repoRoot, "contracts/src/Halo2Verifier.sol"))).digest("hex");
const tokenInfo = parseAbi(["function name() view returns (string)", "function decimals() view returns (uint8)",
  "function version() view returns (string)", "function DOMAIN_SEPARATOR() view returns (bytes32)"]);
const hookInfo = parseAbi(["function verifier() view returns (address)", "function registry() view returns (address)"]);
type Reader = Awaited<ReturnType<typeof chainReader>>;
type Payment = { buyer: Address; requestId: string; settlementTx: Hash; validationTx: Hash; nonce: Hash };

function buyerAccount() {
  if (mode === "--init-buyer" && !process.env.BASE_SEPOLIA_CLIENT_PRIVATE_KEY && !existsSync(keyPath)) {
    writeFileSync(keyPath, generatePrivateKey() + "\n", { flag: "wx", mode: 0o600 });
  }
  if (!process.env.BASE_SEPOLIA_CLIENT_PRIVATE_KEY) {
    if (!existsSync(keyPath)) throw new Error("Run pnpm run pay:sepolia --init-buyer first");
    const stat = lstatSync(keyPath);
    assert(stat.isFile() && (stat.mode & 0o077) === 0, "Buyer key must be an owner-only file");
    process.env.BASE_SEPOLIA_CLIENT_PRIVATE_KEY = readFileSync(keyPath, "utf8").trim();
  }
  const account = privateKeyToAccount(Bytes32Schema.parse(process.env.BASE_SEPOLIA_CLIENT_PRIVATE_KEY));
  const address = AddressSchema.parse(account.address);
  assert(address !== provider, "The buyer and provider must be different wallets");
  return address;
}

async function checkDeployment(reader: Reader) {
  const [agent, verifier, registry] = await Promise.all([
    reader.readContract({ address: m.identityRegistry, abi: identityAbi, functionName: "getAgentByWallet", args: [provider] }),
    reader.readContract({ address: m.zkValidationHook, abi: hookInfo, functionName: "verifier" }),
    reader.readContract({ address: m.zkValidationHook, abi: hookInfo, functionName: "registry" }),
  ]);
  assert(agent[2] && agent[0] === id && verifier.toLowerCase() === m.halo2Verifier &&
    registry.toLowerCase() === m.validationRegistry, "Published agent or verifier mismatch");
  const token = { address: asset, abi: tokenInfo };
  const info = await Promise.all((["name", "decimals", "version", "DOMAIN_SEPARATOR"] as const)
    .map(functionName => reader.readContract({ ...token, functionName })));
  const hashString = (s: string) => keccak256(stringToHex(s));
  const domain = keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
    [hashString("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
      hashString("USDC"), hashString("2"), 84532n, asset],
  ));
  assert.deepEqual(info, ["USDC", 6, "2", domain]);
}

const balance = (reader: Reader, owner: Address, blockNumber?: bigint) => reader.readContract({
  address: asset, abi: tokenAbi, functionName: "balanceOf", args: [owner], blockNumber });

async function verify(reader: Reader, payment: Payment) {
  const { buyer, requestId, settlementTx, validationTx, nonce } = payment;
  assert(buyer !== provider && settlementTx !== validationTx);
  const [settled, verified, tx] = await Promise.all([
    reader.getTransactionReceipt({ hash: settlementTx }),
    reader.getTransactionReceipt({ hash: validationTx }),
    reader.getTransaction({ hash: validationTx }),
  ]);
  assert(settled.status === "success" && verified.status === "success" && verified.blockNumber >= settled.blockNumber);
  assert.equal(settled.to?.toLowerCase(), asset);
  assert.equal(verified.to?.toLowerCase(), m.zkValidationHook);
  assert.equal(verified.from.toLowerCase(), buyer);
  if (mode === "--verify") {
    const finalized = await reader.getBlock({ blockTag: "finalized" });
    assert(verified.blockNumber <= finalized.number, "Waiting for Base Sepolia finality");
  }
  const logs = settled.logs.filter(log => log.address.toLowerCase() === asset);
  const used = parseEventLogs({ abi: tokenAbi, logs, eventName: "AuthorizationUsed" });
  const transfers = parseEventLogs({ abi: tokenAbi, logs, eventName: "Transfer" });
  assert.equal(used.filter(({ args }) => args.authorizer.toLowerCase() === buyer && args.nonce === nonce).length, 1);
  assert.equal(transfers.filter(({ args }) => args.from.toLowerCase() === buyer &&
    args.to.toLowerCase() === provider && args.value === price).length, 1);
  assert.equal(tx.from.toLowerCase(), buyer);
  assert.equal(tx.to?.toLowerCase(), m.zkValidationHook);
  const { args: [agent, requestHash, packet] } = decodeFunctionData({ abi: hookAbi, data: tx.input });
  assert.equal(agent, id);
  const { args: [proof, instances] } = decodeFunctionData({
    abi: parseAbi(["function verifyProof(bytes,uint256[]) returns (bool)"]), data: packet,
  });
  // This deployed circuit uses scale 8 and nonnegative, normalized F32 features.
  assert.equal(proof.length, 2 + 2 * 3072);
  assert.equal(instances.length, 14);
  assert.deepEqual(instances.slice(0, 12), exampleFeatures.map(x => BigInt(Math.round(Math.fround(x) * 256))));
  const digest = keccak256(packet);
  const binding = [runtime.network, m.identityRegistry, m.providerAgentId, buyer, provider, requestId,
    buyer, exampleFeatures, true, settlementTx, digest];
  assert.equal(requestHash, keccak256(stringToHex(JSON.stringify(binding))));
  const [exists, valid, gas, recordedDigest] = await reader.readContract({ address: m.validationRegistry,
    abi: validationAbi, functionName: "validations", args: [id, buyer, requestHash], blockNumber: verified.blockNumber });
  assert(exists && valid && gas > 100_000n && digest === recordedDigest);
  const registryLogs = verified.logs.filter(log => log.address.toLowerCase() === m.validationRegistry);
  const recorded = parseEventLogs({ abi: validationAbi, eventName: "ValidationRecorded", logs: registryLogs });
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0].args, { agentId: id, requestHash, valid: true, gasUsed: gas });
  const events = parseEventLogs({ abi: validationAbi, eventName: "ValidationEvidence", logs: registryLogs });
  assert.equal(events.filter(({ args }) => args.agentId === id && args.requestHash === requestHash &&
    args.validator.toLowerCase() === buyer && args.calldataHash === digest).length, 1);
  const before = settled.blockNumber - 1n;
  const after = settled.blockNumber;
  const [b0, b1, p0, p1] = await Promise.all([balance(reader, buyer, before), balance(reader, buyer, after),
    balance(reader, provider, before), balance(reader, provider, after)]);
  assert.deepEqual([b1 - b0, p1 - p0], [-price, price]);
  return { chainId: 84532, asset, provider, amount: String(price), agentId: Number(id), ...payment,
    settlementBlock: String(after), settlementGas: String(settled.gasUsed),
    validationBlock: String(verified.blockNumber), validationGas: String(verified.gasUsed),
    requestHash, calldataHash: digest, verifierGas: String(gas), valid, balanceDelta: [String(b1 - b0), String(p1 - p0)] };
}

async function rehearse(reader: Reader, buyer: Address) {
  const url = new URL(runtime.zkUrl);
  assert(url.hostname === "127.0.0.1" && url.protocol === "http:");
  const supported = await fetch(runtime.facilitatorUrl + "/supported", { redirect: "error", signal: AbortSignal.timeout(20_000) });
  assert(supported.ok, "Facilitator unavailable");
  const { kinds } = await supported.json();
  assert(kinds.some((item: { x402Version: number; network: string; scheme: string }) =>
    item.x402Version === 2 && item.network === runtime.network && item.scheme === "exact"));
  const request = { walletAddress: buyer, features: exampleFeatures, requireZkProof: true };
  const challenge = await fetch(new URL("/api/v1/risk-score", runtime.gatewayUrl), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    redirect: "error", signal: AbortSignal.timeout(30_000) });
  assert.equal(challenge.status, 402, "Expected a live HTTP 402 challenge");
  const quote = JSON.parse(Buffer.from(challenge.headers.get("payment-required") || "", "base64").toString());
  const [offer] = quote.accepts;
  assert(quote.x402Version === 2 && offer.network === runtime.network && offer.scheme === "exact" &&
    offer.asset.toLowerCase() === asset && offer.payTo.toLowerCase() === provider && offer.amount === String(price));
  console.log("HTTP 402 · x402 v2 exact · 0.01 test USDC to", provider);
  async function post(path: string, body: unknown) {
    const response = await fetch(new URL(path, url), { method: "POST", redirect: "error",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    assert(response.ok, "Local prover failed");
    return response.json();
  }
  const proof = await post("/infer-and-prove", { features: exampleFeatures });
  assert.equal(proof.zk.modelCommitment, "0x" + sha);
  assert.equal((await post("/verify", { features: exampleFeatures, ...proof })).verified, true);
  const simulation = await reader.simulateContract({ address: m.zkValidationHook, abi: hookAbi,
    functionName: "verifyAndRecord", account: buyer, args: [id, keccak256(proof.zk.calldataHex), proof.zk.calldataHex] });
  assert.equal(simulation.result, true);
  const [eth, tokens, gasPrice] = await Promise.all([reader.getBalance({ address: buyer }),
    balance(reader, buyer), reader.getGasPrice()]);
  console.log("Native proof and Base Sepolia eth_call passed. Buyer:", formatUnits(tokens, 6), "test USDC,",
    formatEther(eth), "test ETH");
  return { request, funded: tokens >= price && eth >= 2_000_000n * gasPrice * 2n };
}

async function main() {
  assert(["--check", "--buy", "--verify", "--init-buyer", "--recover"].includes(mode));
  assert(runtime.mode === "base-sepolia" && runtime.chain.id === 84532 && runtime.network === "eip155:84532");
  assert(runtime.asset === asset && runtime.rpc === "https://sepolia.base.org" &&
    runtime.facilitatorUrl === "https://x402.org/facilitator");
  assert(id === 1n && m.providerWallet === provider && sha === deployment.verifierSourceSha256 &&
    m.zkValidationHook === "0xf09c61fe0477879a52713ff35a833adfd27fbaf9" &&
    m.identityRegistry === "0x265f5ce65221403e0beecce972f8d770ecc7e5be" &&
    m.reputationRegistry === "0xa232b343ecb461b71f41192f5eb1abf30f219e90", "Unexpected testnet deployment");
  if (mode === "--verify") {
    const reader = await chainReader(runtime);
    await checkDeployment(reader);
    const record = JSON.parse(readFileSync(published, "utf8"));
    const checked = await verify(reader, { buyer: AddressSchema.parse(record.buyer),
      requestId: RequestIdSchema.parse(record.requestId), settlementTx: Bytes32Schema.parse(record.settlementTx),
      validationTx: Bytes32Schema.parse(record.validationTx), nonce: Bytes32Schema.parse(record.nonce) });
    assert.deepEqual(checked, record);
    console.log("Base Sepolia payment and proof verified:", JSON.stringify(checked));
    return;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const buyer = buyerAccount();
  console.log("Base Sepolia buyer", buyer);
  if (mode === "--init-buyer") return;
  const reader = await chainReader(runtime);
  await checkDeployment(reader);
  const intent = join(dir, "purchase-" + buyer + ".json");
  const resultPath = join(dir, "receipt-" + buyer + ".json");
  const inspect = () => {
    assert(existsSync(intent), "No saved purchase intent for this buyer");
    const saved = JSON.parse(readFileSync(intent, "utf8"));
    assert(saved.buyer === buyer && saved.provider === provider && saved.chainId === 84532 && saved.amount === String(price),
      "Saved purchase does not match this deployment");
    return RequestIdSchema.parse(saved.requestId);
  };
  const write = (path: string, object: unknown) => writeFileSync(path, JSON.stringify(object, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  if (mode === "--recover" || (mode === "--buy" && existsSync(intent))) {
    const requestId = inspect();
    if (existsSync(resultPath)) {
      const record = JSON.parse(readFileSync(resultPath, "utf8"));
      assert(record.buyer === buyer && record.requestId === requestId);
      console.log("Rechecked without signing:", JSON.stringify(await verify(reader, record)));
    } else {
      const agent = await createAgent(runtime);
      const record = agent.payment(requestId);
      console.log("Existing intent. No new signature.", requestId, record ? await agent.recover(requestId) : "No reservation");
      process.exitCode = 2;
    }
    return;
  }
  if (mode === "--buy") {
    assert(!existsSync(resultPath), "Found an existing receipt without its original intent");
    if (existsSync(published)) {
      const prior = JSON.parse(readFileSync(published, "utf8"));
      assert(AddressSchema.parse(prior.buyer) !== buyer, "This buyer already has a published payment. Use --verify.");
    }
  }
  const gateway = createServer(createGateway(runtime, false, String(price)));
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  try {
    const address = gateway.address();
    assert(address && typeof address !== "string");
    runtime.gatewayUrl = "http://127.0.0.1:" + address.port;
    const { request, funded } = await rehearse(reader, buyer);
    if (mode === "--check") {
      console.log("Read-only checks passed.", funded ? "Buyer funded." : "Funding still needed.");
      return;
    }
    assert(funded, "Insufficient test USDC or gas for verification");
    const agent = await createAgent(runtime, undefined, { sepoliaDemoRecipient: provider });
    assert.equal(agent.payer.toLowerCase(), buyer);
    const requestId = randomUUID();
    write(intent, { buyer, requestId, chainId: 84532, provider, amount: String(price) });
    console.log("Saved purchase intent", requestId);
    const { result, evidence } = await agent.run(request, undefined, requestId);
    if (result.status !== "accepted") throw new Error("Purchase " + result.status + " " + result.reason);
    assert.deepEqual(evidence.http, [402, 200]);
    assert(evidence.signatures === 1 && evidence.nativeValid && evidence.onchainValid && evidence.validationTx);
    const record = { buyer, requestId, settlementTx: result.payment.txHash,
      validationTx: evidence.validationTx, nonce: result.payment.nonce };
    write(resultPath, record);
    const verified = await verify(reader, record);
    write(join(dir, "verified-" + buyer + ".json"), verified);
    console.log("Paid and verified", JSON.stringify(verified));
  } finally {
    gateway.close();
    gateway.closeAllConnections();
  }
}

// Never log transport objects, private configuration or signed payloads.
main().catch(error => {
  const message = error instanceof Error ? error.message.split("\n")[0] : "operation failed";
  console.error("Base Sepolia:", message.replace(/0x[0-9a-f]{64,}/gi, "[redacted]").slice(0, 150));
  process.exitCode = 1;
});
