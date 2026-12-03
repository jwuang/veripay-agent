import { readRuntime } from "@veripay/shared/runtime";
import { createFacilitator } from "./server.js";

const runtime = readRuntime();
const app = await createFacilitator(runtime);
app.listen(Number(process.env.FACILITATOR_PORT || 4020), "127.0.0.1");
