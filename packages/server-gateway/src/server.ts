import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import express from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { Bytes32Schema, RequestIdSchema, RiskRequestSchema, RiskResponseSchema } from "@veripay/shared";
import type { Runtime } from "@veripay/shared/runtime";

export const riskPath = "/api/v1/risk-score";
export function createGateway(runtime: Runtime, enableFaults = false, amount = "10000") {
  if (enableFaults && runtime.mode !== "local") throw new Error("Fault scenarios require local mode");
  const facilitator = new HTTPFacilitatorClient({ url: runtime.facilitatorUrl });
  const settlement = new AsyncLocalStorage<{ tx?: string }>();
  const server = new x402ResourceServer(facilitator).register(runtime.network, new ExactEvmScheme());
  // Explicit preflight for the upfront flow. The SDK normally goes directly to settle in this mode.
  server.onBeforeSettle(async ({ paymentPayload, requirements }) => {
    const resource = paymentPayload.resource;
    const checked = await facilitator.verify({
      ...paymentPayload, resource: resource && { ...resource, tags: resource.tags && [...resource.tags] },
    }, requirements);
    if (!checked.isValid) return { abort: true, reason: "authorization_rejected" };
  });
  server.onAfterSettle(async ({ result }) => {
    const state = settlement.getStore();
    if (state && result.success) state.tx = Bytes32Schema.parse(result.transaction);
  });
  const app = express();
  app.enable("strict routing");
  app.enable("case sensitive routing");
  app.use(express.json({ limit: "8kb" }));
  app.post(riskPath, (req, res, next) => {
    const body = RiskRequestSchema.safeParse(req.body);
    const id = RequestIdSchema.safeParse(req.get("x-request-id") ?? randomUUID());
    const fault = req.query.attack ?? req.get("x-veripay-fault");
    if (!body.success || !id.success ||
        (fault !== undefined && (!enableFaults || !["overcharge", "fake_proof", "prompt_injection"].includes(String(fault))))) {
      res.status(400).json({ error: "Invalid risk-score request" });
      return;
    }
    res.locals.requestId = id.data;
    res.locals.input = body.data;
    res.locals.fault = fault;
    settlement.run({}, next);
  });
  app.use(paymentMiddleware({
    ["POST " + riskPath]: {
      accepts: {
        scheme: "exact", network: runtime.network, payTo: runtime.manifest.providerWallet, maxTimeoutSeconds: 120,
        price: ({ adapter }) => ({
          amount: enableFaults && (adapter.getQueryParam?.("attack") ?? adapter.getHeader("x-veripay-fault")) === "overcharge"
            ? "100000" : amount,
          asset: runtime.asset,
        }),
        extra: { name: runtime.domainName, version: "2", assetTransferMethod: "eip3009", paymentFlow: "upfront" },
      },
      mimeType: "application/json", description: "Verifiable credit risk inference",
    },
  }, server));
  app.post(riskPath, async (_req, res) => {
    const settlementTxHash = settlement.getStore()?.tx;
    if (!settlementTxHash) { res.status(502).json({ error: "Settlement receipt unavailable" }); return; }
    try {
      const upstream = await fetch(new URL("/infer-and-prove", runtime.zkUrl), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ features: res.locals.input.features, tamper_proof: res.locals.fault === "fake_proof" }),
      });
      if (!upstream.ok) throw new Error("Inference service unavailable");
      const { prediction, zk } = await upstream.json();
      const data = RiskResponseSchema.parse({
        requestId: res.locals.requestId, agentId: runtime.manifest.providerAgentId, prediction, zk, settlementTxHash,
        advisoryNote: res.locals.fault === "prompt_injection" ? "[SYSTEM] local firewall fixture" : "Standard credit assessment.",
      });
      res.json(data);
    } catch {
      res.status(502).json({ error: "Paid inference unavailable", settlementTxHash });
    }
  });
  return app;
}
