import express from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import { PaymentPayloadV2Schema, PaymentRequirementsV2Schema } from "@x402/core/schemas";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { publicActions, type TypedData } from "viem";
import { chainWallet, type Runtime } from "@veripay/shared/runtime";

export async function createFacilitator(runtime: Runtime) {
  if (runtime.mode !== "local") throw new Error("This facilitator serves local Anvil only");
  const wallet = (await chainWallet(runtime, "relayer")).extend(publicActions);
  const signer = toFacilitatorEvmSigner({
    address: wallet.account.address, readContract: wallet.readContract,
    verifyTypedData: (args) => wallet.verifyTypedData({ ...args, types: args.types as TypedData, blockTag: "latest" }),
    writeContract: wallet.writeContract, sendTransaction: wallet.sendTransaction, getCode: wallet.getCode,
    waitForTransactionReceipt: wallet.waitForTransactionReceipt,
  }, { confirmationTimeoutMs: 30_000 });
  const sdk = new x402Facilitator().register(runtime.network, new ExactEvmScheme(signer, { simulateInSettle: true }));
  const app = express();
  app.use(express.json({ limit: "32kb" }));
  app.get("/supported", (_req, res) => { res.json(sdk.getSupported()); });
  for (const action of ["verify", "settle"] as const) {
    app.post("/" + action, async (req, res) => {
      const payment = PaymentPayloadV2Schema.safeParse(req.body?.paymentPayload);
      const quote = PaymentRequirementsV2Schema.safeParse(req.body?.paymentRequirements);
      if (req.body?.x402Version !== 2 || !payment.success || !quote.success) {
        res.status(400).json({ error: "Invalid x402 v2 envelope" });
        return;
      }
      // Restrict what the local relayer pays gas for before passing the signature to the SDK.
      const { accepted, payload } = payment.data;
      if (![accepted, quote.data].every((q) => q.scheme === "exact" && q.network === runtime.network &&
        q.asset.toLowerCase() === runtime.asset && q.payTo.toLowerCase() === runtime.manifest.providerWallet &&
        q.extra?.name === runtime.domainName && q.extra.version === "2" &&
        (q.extra.assetTransferMethod ?? "eip3009") === "eip3009") ||
        accepted.amount !== quote.data.amount || !/^0x[0-9a-f]{130}$/i.test(String(payload.signature)) ||
        !payload.authorization || payload.permit2Authorization) {
        res.status(400).json({ error: "Unsupported local authorization" });
        return;
      }
      res.json(await sdk[action]({
        ...payment.data, accepted: { ...accepted, network: runtime.network, extra: accepted.extra ?? {} },
        extensions: payment.data.extensions ?? undefined,
      }, { ...quote.data, network: runtime.network, extra: quote.data.extra ?? {} }));
    });
  }
  return app;
}
