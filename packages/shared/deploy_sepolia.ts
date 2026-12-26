import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { zeroAddress, createPublicClient, createTestClient, createWalletClient, encodeDeployData, encodeFunctionData, formatEther, http, keccak256,
  parseAbi, parseEventLogs, parseTransaction, recoverTransactionAddress, TransactionNotFoundError, type Abi,
  type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { hookAbi, identityAbi, validationAbi } from "./src/chain.js";
import { repoRoot } from "./src/runtime.js";

const envPath = join(repoRoot, ".env");
const officialRpc = "https://sepolia.base.org";

function initWallet() {
  if (existsSync(envPath) || process.env.BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY || process.env.BASE_SEPOLIA_RPC_URL) {
    throw new Error("Existing .env or Base Sepolia configuration found. Nothing changed. Use --check.");
  }
  execFileSync("git", ["check-ignore", "-q", "--", ".env"], { cwd: repoRoot });
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  writeFileSync(envPath, `BASE_SEPOLIA_RPC_URL=${officialRpc}\nBASE_SEPOLIA_DEPLOYER_PRIVATE_KEY=${key}\n`,
    { flag: "wx", mode: 0o600 });
  console.log("Base Sepolia test-only wallet:", address);
  console.log("Keep .env private. Use only this public address to obtain Base Sepolia test ETH.");
}

async function main() {
  const [mode, directory, ...extra] = process.argv.slice(2);
  const rehearsal = mode === "--rehearsal" && Boolean(directory);
  const checkOnly = mode === "--check";
  if (extra.length || (!rehearsal && (directory !== undefined || ![undefined, "--check", "--init-wallet"].includes(mode)))) {
    throw new Error("Use pnpm run deploy:sepolia with --init-wallet, --check or --rehearse");
  }
  if (mode === "--init-wallet") return initWallet();
  if (!rehearsal) config({ path: envPath, quiet: true });
  const rpc = process.env.BASE_SEPOLIA_RPC_URL || (checkOnly ? officialRpc : undefined);
  if (!rpc || (!rehearsal && !checkOnly && !process.env.BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY)) {
    throw new Error("Set BASE_SEPOLIA_RPC_URL and BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY for a funded testnet signer");
  }
  if (rehearsal ? new URL(rpc).hostname !== "127.0.0.1" : new URL(rpc).protocol !== "https:") {
    throw new Error("Use loopback for a rehearsal and HTTPS for Base Sepolia");
  }
  const reader = createPublicClient({ chain: baseSepolia, transport: http(rpc), pollingInterval: rehearsal ? 100 : 2000 });
  if (await reader.getChainId() !== baseSepolia.id) throw new Error("Expected chain 84532");
  const canonical = rehearsal ? reader : createPublicClient({ chain: baseSepolia, transport: http(officialRpc) });
  if (rehearsal) {
    assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
  } else if (await canonical.getChainId() !== baseSepolia.id) {
    throw new Error("Official RPC did not return chain 84532");
  }
  const checkpoint = await canonical.getBlock({ blockTag: "finalized" });
  assert(checkpoint.hash && checkpoint.number !== null, "Missing finalized block");
  const node = await reader.getBlock({ blockNumber: checkpoint.number });
  assert.equal(node.hash, checkpoint.hash, "Base Sepolia finalized block mismatch");
  const key = rehearsal ? generatePrivateKey() : process.env.BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY;
  if (checkOnly) {
    console.log("Read-only: Base Sepolia 84532, finalized block", String(checkpoint.number), checkpoint.hash);
    if (!key) {
      console.log("No signer configured. Use --init-wallet or configure the ignored .env.");
      return;
    }
  }
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Invalid testnet deployer key format");
  let account: PrivateKeyAccount;
  try { account = privateKeyToAccount(key as Hex); }
  catch { throw new Error("Invalid testnet deployer key"); }
  if (checkOnly) {
    const balance = await canonical.getBalance({ address: account.address });
    console.log("Deployer:", account.address, "Balance:", formatEther(balance), "Base Sepolia ETH");
    if (!balance) console.log("Fund this address with Base Sepolia test ETH before deploying.");
    return;
  }
  const wallet = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) });
  if (rehearsal) await createTestClient({ chain: baseSepolia, mode: "anvil", transport: http(rpc) })
    .setBalance({ address: account.address, value: 10n ** 19n });
  const contracts = join(repoRoot, "contracts");
  const journal = rehearsal ? directory! : join(contracts, "broadcast", "veripay-sepolia", account.address);
  mkdirSync(journal, { recursive: true, mode: 0o700 });
  const sourceHash = createHash("sha256").update(readFileSync(join(contracts, "src/Halo2Verifier.sol"))).digest("hex");
  const packet = readFileSync(join(repoRoot, "zkml-service/artifacts/by-verifier", sourceHash, "calldata.hex"), "utf8").trim() as Hex;
  execFileSync("forge", ["build"], { cwd: contracts, stdio: "inherit" });

  // Save each signed intent before sending. Concurrent invocations reuse the winning file and hash.
  async function mine(step: string, data: Hex, to?: Address, gas?: bigint) {
    const path = join(journal, step + ".signed");
    if (!existsSync(path)) {
      const request = await wallet.prepareTransactionRequest({ account, to, data, gas, type: "eip1559" });
      const candidate = await wallet.signTransaction(request);
      const tmp = path + "." + randomUUID();
      writeFileSync(tmp, candidate, { mode: 0o600, flag: "wx" });
      try { linkSync(tmp, path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      finally { unlinkSync(tmp); }
    }
    const saved = readFileSync(path, "utf8");
    assert(/^0x02(?:[a-f0-9]{2})+$/i.test(saved), "Expected a signed EIP-1559 transaction");
    const signed = saved as `0x02${string}`;
    const parsed = parseTransaction(signed);
    assert.equal(parsed.chainId, baseSepolia.id);
    assert.equal(parsed.value ?? 0n, 0n);
    assert.equal(await recoverTransactionAddress({ serializedTransaction: signed }), account.address);
    assert.equal(parsed.data, data, "Existing deployment intent differs");
    assert.equal(parsed.to?.toLowerCase(), to?.toLowerCase());
    const hash = keccak256(signed);
    try { await reader.getTransaction({ hash }); } catch (error) {
      if (!(error instanceof TransactionNotFoundError)) throw error;
      try { await wallet.sendRawTransaction({ serializedTransaction: signed }); }
      catch (sendError) { if (!(await reader.getTransaction({ hash }).catch(() => null))) throw sendError; }
    }
    const receipt = await canonical.waitForTransactionReceipt({ hash, timeout: 120_000, confirmations: rehearsal ? 1 : 2 });
    assert.equal(receipt.status, "success", step + " reverted");
    return receipt;
  }
  async function deploy(name: string, args: Address[] = []) {
    const file = join(contracts, "out", name + ".sol", name + ".json");
    const artifact: { abi: Abi; bytecode: { object: Hex } } = JSON.parse(readFileSync(file, "utf8"));
    const receipt = await mine(name, encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args }));
    assert(receipt.contractAddress && await canonical.getCode({ address: receipt.contractAddress, blockNumber: receipt.blockNumber }));
    return { address: receipt.contractAddress, hash: receipt.transactionHash };
  }
  async function verifyDeployment() {
    const identity = await deploy("IdentityRegistry");
    const reputation = await deploy("ReputationRegistry", [identity.address, zeroAddress]);
    const verifier = await deploy("Halo2Verifier");
    const registry = await deploy("ValidationRegistry", [identity.address, verifier.address]);
    const hook = await canonical.readContract({ address: registry.address, abi: parseAbi(["function hook() view returns (address)"]), functionName: "hook" });
    const registration = await mine("register", encodeFunctionData({ abi: identityAbi, functionName: "register",
      args: ["urn:veripay:base-sepolia:risk-provider"] }), identity.address);
    const [agent] = parseEventLogs({ abi: identityAbi, eventName: "Registered",
      logs: registration.logs.filter(l => l.address.toLowerCase() === identity.address.toLowerCase()) });
    assert.equal(agent.args.owner.toLowerCase(), account.address.toLowerCase());
    const digest = keccak256(packet);
    const result = await mine("verify", encodeFunctionData({ abi: hookAbi, functionName: "verifyAndRecord",
      args: [agent.args.agentId, digest, packet] }), hook, 2_000_000n);
    const [exists, valid, segmentGas, recorded] = await canonical.readContract({ address: registry.address, abi: validationAbi,
      functionName: "validations", args: [agent.args.agentId, account.address, digest], blockNumber: result.blockNumber });
    assert(exists && valid && segmentGas > 100_000n && recorded === digest, "Hook did not record a valid bound proof");
    return { chainId: baseSepolia.id, identityRegistry: identity.address, reputationRegistry: reputation.address,
      halo2Verifier: verifier.address, validationRegistry: registry.address, zkValidationHook: hook, providerWallet: account.address,
      providerAgentId: Number(agent.args.agentId), verifierSourceSha256: sourceHash, verifierDeploymentTx: verifier.hash,
      verificationTx: result.transactionHash, requestHash: digest, gasUsed: String(result.gasUsed), verifierGas: String(segmentGas) };
  }
  const evidence = await verifyDeployment();
  if (rehearsal) {
    const head = (await reader.getBlock()).hash;
    assert.deepEqual(await verifyDeployment(), evidence);
    assert.equal((await reader.getBlock()).hash, head, "Retry mined another transaction");
    console.log("Sepolia rehearsal: local valid proof, " + evidence.gasUsed + " receipt Gas, " + evidence.verifierGas + " verifier Gas, retry mined zero blocks");
  } else {
    const manifest = join(contracts, "deployments/base-sepolia.json");
    mkdirSync(join(contracts, "deployments"), { recursive: true });
    const tmp = manifest + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(evidence, null, 2) + "\n"); renameSync(tmp, manifest);
    for (const hash of [evidence.verifierDeploymentTx, evidence.verificationTx]) console.log("https://sepolia.basescan.org/tx/" + hash);
  }
}

main().catch(error => { console.error(error.shortMessage ?? error.message); process.exitCode = 1; });
