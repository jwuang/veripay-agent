import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { readRuntime } from "@veripay/shared/runtime";
import { Bytes32Schema, RequestIdSchema, RiskRequestSchema } from "@veripay/shared";
import { createAgent, exampleFeatures, SettledRequestError } from "./agent.js";

const { values, positionals } = parseArgs({ options: {
  scenario: { type: "string" }, "request-id": { type: "string" }, history: { type: "boolean" },
  recover: { type: "string" }, tx: { type: "string" },
}, allowPositionals: true });
const scenario = values.scenario;
const recovery = values.recover !== undefined;
if ((values.history && recovery) || (values.tx !== undefined && !recovery) ||
    ((recovery || values.history) && (positionals.length || scenario !== undefined || values["request-id"] !== undefined))) {
  throw new Error("Use --history, --recover <request-id> [--tx <hash>], or a purchase with optional --request-id");
}
if (positionals.length > 1 || (scenario !== undefined && scenario !== "overcharge" && scenario !== "fake_proof" && scenario !== "prompt_injection")) {
  throw new Error("Expected one optional risk-request JSON argument and a supported --scenario");
}
const agent = await createAgent(readRuntime());
const suppliedId = RequestIdSchema.optional().parse(values["request-id"]);
if (values.history) {
  console.log(JSON.stringify(agent.history(), null, 2));
} else if (recovery) {
  const record = await agent.recover(RequestIdSchema.parse(values.recover), Bytes32Schema.optional().parse(values.tx));
  console.log(JSON.stringify(record, null, 2));
  if (!record.settlementTx) process.exitCode = 1;
} else if (suppliedId && agent.payment(suppliedId)) {
  const record = await agent.recover(suppliedId);
  console.log(JSON.stringify({ requestId: suppliedId, result: { status: "blocked", reason: "REQUEST_REPLAY" },
    evidence: { signatures: 0, http: [] }, record }, null, 2));
  process.exitCode = 2;
} else {
  const requestId = suppliedId ?? randomUUID();
  console.error("Request ID:", requestId);
  const input = positionals[0] ? JSON.parse(positionals[0]) :
    { walletAddress: agent.payer, features: exampleFeatures, requireZkProof: true };
  try {
    const outcome = await agent.run(RiskRequestSchema.parse(input), scenario, requestId);
    console.log(JSON.stringify({ requestId, ...outcome, record: agent.payment(requestId) }, null, 2));
    if (outcome.result.status !== "accepted") process.exitCode = 2;
  } catch (error) {
    if (!(error instanceof SettledRequestError)) throw error;
    console.error(JSON.stringify({ code: error.code, message: error.message, ...error.charge, evidence: error.evidence }));
    process.exitCode = 1;
  }
}
