import { RequestIdSchema } from "@veripay/shared";
import { readRuntime } from "@veripay/shared/runtime";
import { openEscrow } from "./escrowRecovery.js";
import { runEscrowTrial } from "./escrowTrial.js";

const [action, input, ...extra] = process.argv.slice(2);
if (extra.length || (action === "list" ? input !== undefined : !["buy", "show", "refund"].includes(action) || !input)) {
  throw new Error("Use escrow list, or escrow buy|show|refund <request-uuid>");
}
const runtime = readRuntime();
const journal = await openEscrow(runtime);
if (action === "list") {
  console.log(JSON.stringify(await journal.list(), null, 2));
} else {
  const id = RequestIdSchema.parse(input);
  if (action === "buy" && !journal.has(id)) {
    try {
      await runEscrowTrial(runtime, "valid", id, Array(12).fill(0.5));
    } catch (error) {
      if (!journal.has(id)) throw error;
      console.error("Escrow trial interrupted. Check the original request before starting another order.");
      process.exitCode = 1;
    }
  }
  const result = await (action === "refund" ? journal.refund(id) : journal.inspect(id));
  console.log(JSON.stringify(result, null, 2));
  if (action === "refund" && result.status !== "refunded") process.exitCode = 2;
  if (action === "buy" && result.status !== "released") process.exitCode = 1;
}
