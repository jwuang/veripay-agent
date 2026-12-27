import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia, foundry } from "viem/chains";
import { z } from "zod";
import { AddressSchema } from "./index.js";

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const manifestSchema = z.object({
  chainId: z.number().int(), providerAgentId: z.number().int().positive(), providerWallet: AddressSchema,
  identityRegistry: AddressSchema, reputationRegistry: AddressSchema, validationRegistry: AddressSchema,
  zkValidationHook: AddressSchema, halo2Verifier: AddressSchema, mockUSDC: AddressSchema.optional(),
  riskEscrow: AddressSchema.optional(),
});

export function readRuntime(options: { skipEnvFile?: boolean } = {}) {
  if (!options.skipEnvFile) loadEnv({ path: resolve(repoRoot, ".env"), quiet: true });
  const mode = z.enum(["local", "base-sepolia"]).parse(process.env.NETWORK_MODE ?? "local");
  const local = mode === "local";
  const chain = local ? foundry : baseSepolia;
  const file = process.env.DEPLOYMENTS_FILE || resolve(repoRoot, "contracts/deployments", mode + ".json");
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  if (manifest.chainId !== chain.id) throw new Error("Deployment manifest chain mismatch");
  const rpc = local ? process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545" : process.env.BASE_SEPOLIA_RPC_URL;
  if (!rpc) throw new Error("Set BASE_SEPOLIA_RPC_URL for the testnet");
  if (local && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(rpc).hostname)) {
    throw new Error("Local mode requires a loopback Anvil RPC");
  }
  const network = local ? "eip155:31337" as const : "eip155:84532" as const;
  const asset = AddressSchema.parse(local ? manifest.mockUSDC : "0x036cbd53842c5426634e7929541ec2318f3dcf7e");
  return {
    mode, chain, network, rpc, asset, manifest, domainName: local ? "MockUSDC" : "USDC",
    facilitatorUrl: process.env.X402_FACILITATOR_URL || (local ? "http://127.0.0.1:4020" : "https://x402.org/facilitator"),
    zkUrl: process.env.ZKML_SERVICE_URL || "http://127.0.0.1:8000",
    gatewayUrl: process.env.GATEWAY_URL || "http://127.0.0.1:4021",
  };
}
export type Runtime = ReturnType<typeof readRuntime>;

export async function chainReader(runtime: Runtime) {
  const client = createPublicClient({ chain: runtime.chain, transport: http(runtime.rpc), pollingInterval: runtime.mode === "local" ? 100 : 1500 });
  if (await client.getChainId() !== runtime.chain.id) throw new Error("RPC chain mismatch");
  return client;
}

export async function chainWallet(runtime: Runtime, role: "client" | "relayer", selected?: Address) {
  const transport = http(runtime.rpc);
  const unsigned = createWalletClient({ chain: runtime.chain, transport });
  if (await unsigned.getChainId() !== runtime.chain.id) throw new Error("Wallet RPC chain mismatch");
  let account: Address | PrivateKeyAccount;
  if (runtime.mode === "base-sepolia") {
    if (role !== "client") throw new Error("The local facilitator requires Anvil");
    const key = process.env.BASE_SEPOLIA_CLIENT_PRIVATE_KEY;
    if (!key) throw new Error("Set the Base Sepolia client signing key");
    account = privateKeyToAccount(key as Hex);
  } else {
    const accounts = await unsigned.getAddresses();
    const configured = role === "client" ? process.env.LOCAL_CLIENT_ADDRESS : process.env.LOCAL_RELAYER_ADDRESS;
    account = AddressSchema.parse(selected ?? (configured || accounts[role === "client" ? 1 : 2]));
    if (!accounts.some((a) => a.toLowerCase() === account)) throw new Error("Local wallet must be unlocked on Anvil");
  }
  return createWalletClient({ chain: runtime.chain, transport, account, pollingInterval: runtime.mode === "local" ? 100 : 1500 });
}
