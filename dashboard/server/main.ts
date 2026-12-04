import { startInspector } from "./inspector.js";

const port = Number(process.env.DASHBOARD_PORT || 4173);
const inspector = await startInspector(port);
console.log("VeriPay inspector listening on " + inspector.url);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void inspector.close(); });
}
