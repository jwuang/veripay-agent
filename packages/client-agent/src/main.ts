import { parseArgs } from "node:util";
import { readRuntime } from "@veripay/shared/runtime";
import { RiskRequestSchema } from "@veripay/shared";
import { createAgent, exampleFeatures, SettledRequestError } from "./agent.js";

const { values, positionals } = parseArgs({ options: { scenario: { type: "string" } }, allowPositionals: true });
const scenario = values.scenario;
if (positionals.length > 1 || (scenario !== undefined && scenario !== "overcharge" && scenario !== "fake_proof" && scenario !== "prompt_injection")) {
  throw new Error("Expected one optional risk-request JSON argument and a supported --scenario");
}
const agent = await createAgent(readRuntime());
const input = positionals[0] ? JSON.parse(positionals[0]) :
  { walletAddress: agent.payer, features: exampleFeatures, requireZkProof: true };
try {
  const outcome = await agent.run(RiskRequestSchema.parse(input), scenario);
  console.log(JSON.stringify(outcome, null, 2));
  if (outcome.result.status !== "accepted") process.exitCode = 2;
} catch (error) {
  if (!(error instanceof SettledRequestError)) throw error;
  console.error(JSON.stringify({ code: error.code, message: error.message, ...error.charge, evidence: error.evidence }));
  process.exitCode = 1;
}
