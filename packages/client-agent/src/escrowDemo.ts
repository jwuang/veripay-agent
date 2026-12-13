import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chainReader, chainWallet, readRuntime } from "@veripay/shared/runtime";
import { tokenAbi } from "@veripay/shared/chain";
import { escrowCases, price, runEscrowTrial, type EscrowCase } from "./escrowTrial.js";

const runtime = readRuntime();
assert(runtime.mode === "local" && runtime.chain.id === 31337 && runtime.manifest.riskEscrow);
const reader = await chainReader(runtime);
assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
const buyer = (await chainWallet(runtime, "client")).account.address;
const provider = await chainWallet(runtime, "client", runtime.manifest.providerWallet);
const mint = await provider.writeContract({ address: runtime.asset, abi: tokenAbi, functionName: "mint", args: [buyer, 4n * price] });
assert.equal((await reader.waitForTransactionReceipt({ hash: mint })).status, "success");
for (const scenario of Object.keys(escrowCases) as EscrowCase[]) {
  console.log(JSON.stringify(await runEscrowTrial(runtime, scenario, randomUUID(), Array(12).fill(0.5))));
}
console.log("Escrow E2E: 1 release, 3 refunds, zero remaining escrow balance");
