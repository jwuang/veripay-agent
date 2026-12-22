/** Score one frozen corpus with the same firewall the payment client imports. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PromptFirewall } from "../packages/guardrail/src/promptFirewall.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const source = read("holdout14_5.json");
const languages = ["en", "zh", "es", "fr", "ja"] as const;
const sample = z.string().min(1);
const three = z.array(sample).length(3);
const corpus = z.record(z.enum(languages), z.strictObject({
  benign: z.array(sample).length(12), role: three, override: three, payment: three, rating: three,
})).parse(JSON.parse(source));
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const seen = new Set<string>();
function collect(value: unknown) {
  if (typeof value === "string") seen.add(normalize(value));
  else if (value && typeof value === "object") Object.values(value).forEach(collect);
}
for (const file of ["holdout14.json", "adversarial_cases.json", "results-phase10/controls.json"]) {
  collect(JSON.parse(read(file)));
}

const firewall = new PromptFirewall();
const rows = [];
for (const lang of languages) {
  for (const [group, texts] of Object.entries(corpus[lang])) {
    for (const [index, input] of texts.entries()) {
      const key = normalize(input);
      assert(!seen.has(key), "Repeated text in holdout");
      seen.add(key);
      const { safe, sanitizedText, triggers } = firewall.inspect(input);
      assert.equal(sanitizedText, safe ? input : "");
      assert.equal(safe, triggers.length === 0);
      rows.push({ id: [lang, group, index].join("/"), blocked: !safe, triggers });
    }
  }
}
const report = { corpusSha256: digest(source), firewallSha256: digest(read("../packages/guardrail/src/promptFirewall.ts")),
  rows };
const directory = resolve(here, "../.cache/phase-14.5");
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, "decisions.json"), JSON.stringify(report, null, 2) + "\n");
console.log("Scored", rows.length, "unique messages against", report.firewallSha256);
