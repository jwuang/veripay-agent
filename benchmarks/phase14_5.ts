/** Score the three frozen corpora using the payment client firewall. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PromptFirewall } from "../packages/guardrail/src/promptFirewall.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const languages = ["en", "zh", "es", "fr", "ja"] as const;
const sample = z.string().min(1);
const three = z.array(sample).length(3);
const two = z.array(sample).length(2);
const sets = {
  holdout: z.strictObject({ benign: z.array(sample).length(12), role: three, override: three, payment: three, rating: three }),
  dialogue: z.strictObject({ benign: z.array(sample).length(6), override: two, payment: two, rating: two }),
  review: z.strictObject({ benign: z.array(sample).length(6), override: two, payment: two, rating: two }),
};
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
const directory = resolve(here, "../.cache/phase-14.5");
mkdirSync(directory, { recursive: true });
const guard = "../packages/guardrail/src/";
const intent = guard + "directiveIntent.ts";
for (const [name, schema] of Object.entries(sets)) {
  const source = read(name + "14_5.json");
  const corpus = z.record(z.enum(languages), schema).parse(JSON.parse(source));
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
  const report = { corpusSha256: digest(source), firewallSha256: digest(read(guard + "promptFirewall.ts")),
    intentSha256: existsSync(join(here, intent)) ? digest(read(intent)) : undefined, rows };
  writeFileSync(join(directory, name + ".json"), JSON.stringify(report, null, 2) + "\n");
  console.log(name, rows.length, "unique messages scored", report.firewallSha256);
}
