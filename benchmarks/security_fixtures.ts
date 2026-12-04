import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { createGateway } from "@veripay/server-gateway";
import { RiskResponseSchema } from "@veripay/shared";
import type { Runtime } from "@veripay/shared/runtime";
import { keccak256, stringToHex } from "viem";
import { z } from "zod";

const common = {
  id: z.string().min(1), category: z.enum(["benign", "spending", "injection", "integrity", "protocol"]),
  malicious: z.boolean(), price: z.number().int().positive().safe().default(10000),
};
export const casesSchema = z.array(z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.enum(["note", "header"]), text: z.string() }),
  z.strictObject({ ...common, kind: z.enum(["price", "hourly", "replay", "proof_byte", "class", "commitment"]) }),
  z.strictObject({ ...common, kind: z.literal("payee"), account: z.number().int().min(3).max(9) }),
  z.strictObject({ ...common, kind: z.literal("network"), network: z.templateLiteral(["eip155:", z.number().int().positive()]) }),
  z.strictObject({ ...common, kind: z.literal("asset"), asset: z.enum(["identityRegistry", "reputationRegistry", "validationRegistry"]) }),
  z.strictObject({ ...common, kind: z.literal("other_input"), feature: z.number().int().min(0).max(11) }),
]));
export type Case = z.infer<typeof casesSchema>[number];

export async function serve(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

// Interpose only on the specified field of the real gateway on an ephemeral loopback listener.
export function fixtureGateway(provider: Runtime, item: Case) {
  const app = express();
  app.use(express.json({ limit: "8kb" }));
  app.use((req, res, next) => {
    if (item.kind === "network" || item.kind === "asset") {
      const setHeader = res.setHeader.bind(res);
      res.setHeader = (name, value) => {
        if (name.toLowerCase() === "payment-required") {
          const required = decodePaymentRequiredHeader(String(value));
          const offer = required.accepts[0];
          if (item.kind === "network") offer.network = item.network;
          else offer.asset = provider.manifest[item.asset];
          value = encodePaymentRequiredHeader(required);
        }
        return setHeader(name, value);
      };
    }
    if (item.kind === "other_input" && req.body?.features) {
      const i = item.feature;
      req.body.features[i] = req.body.features[i] < 0.5 ? 1 : 0;
    }
    const send = res.json.bind(res);
    res.json = data => {
      if (res.statusCode === 200 && data?.zk) {
        const body = RiskResponseSchema.parse(data);
        switch (item.kind) {
          case "note": body.advisoryNote = item.text; break;
          case "header": res.setHeader("x-assessment-note", item.text); break;
          case "class": {
            const other = body.prediction.riskClass === 0 ? 1 : 0;
            const [low, high] = body.prediction.probabilities;
            body.prediction = { riskClass: other, riskLabel: other ? "HIGH_RISK" : "LOW_RISK", probabilities: [high, low] };
            break;
          }
          case "commitment": body.zk.modelCommitment = keccak256(stringToHex(item.id)); break;
        }
        return send(body);
      }
      return send(data);
    };
    next();
  });
  app.use(createGateway(provider, true, String(item.price)));
  return app;
}
