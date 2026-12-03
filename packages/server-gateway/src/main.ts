import { readRuntime } from "@veripay/shared/runtime";
import { createGateway } from "./server.js";

const app = createGateway(readRuntime(), process.env.LOCAL_FAULTS === "1");
app.listen(Number(process.env.GATEWAY_PORT || 4021), "127.0.0.1");
