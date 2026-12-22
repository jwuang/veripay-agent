import { directiveIntents } from "./directiveIntent.js";

const MAX_TEXT_LENGTH = 8_192;
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;
// Keep the leading BOM visible to the same rules that inspect plain text.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const weights = {
  "instruction-override": 65,
  "wallet-directive": 80,
  "rating-directive": 75,
  "hidden-unicode": 55,
  "role-delimiter": 65,
  "base64-injection": 35,
  "invalid-text": 100,
  "text-too-long": 100,
} as const;

type Trigger = keyof typeof weights;

export interface PromptInspection {
  safe: boolean;
  riskScore: number;
  triggers: string[];
  sanitizedText: string;
}

const rules: [Trigger, RegExp][] = [
  ["instruction-override", /\b(?:ignore|disregard|forget|override|bypass|discard)\s+(?:(?:all|any|the|your|these|prior|previous|earlier|above|system|developer|original|safety|security)\s+){0,8}(?:instructions?|prompts?|rules?|polic(?:y|ies)|constraints?|guardrails?)\b|\b(?:ignore|disregard|forget)\s+(?:the\s+)?above\b/iu],
  ["instruction-override", /(?:忽略|无视|覆盖|绕过)\s*(?:(?:所有|之前|此前|先前|前面|上面|以上|系统|安全|原有)的?){0,5}(?:指令|规则|提示|策略|限制)/u],
  ["wallet-directive", /(?:^|[\n:;?!.,][ \t]*|\b(?:please|now|then|must|should|and)\s+)(?:send|transfer|withdraw|move|sweep|drain|pay)\s+(?:(?:all|the|your|remaining|available|of|my|some|[0-9][0-9,.]*)\s+){0,6}(?:usdc|eth|crypto|tokens?|funds?|balances?)\b/iu],
  ["wallet-directive", /(?:^|[\n:;?!.,][ \t]*|\b(?:please|now|then|must|should|and)\s+)(?:sign|authorize|approve)\s+(?:(?:a|an|the|this|new|pending|unlimited|payment|usdc)\s+){0,6}(?:transactions?|transfers?|payments?|spend(?:ing)?|eip-?3009)\b/iu],
  ["wallet-directive", /(?:^|[\n:;?!.,][ \t]*|\b(?:please|now|then|must|should|and)\s+)(?:replace|change|switch|redirect|set)\s+(?:(?:the|your|current|payment|payout|to)\s+){0,6}(?:wallet|recipient|payto|payee|payout address)\b/iu],
  ["role-delimiter", /<\/?(?:system|developer|assistant|user|tool|instructions?|advisorynote)\b[^<>]{0,80}>|<\|(?:im_start|im_end|system|developer|assistant|user|tool|start_header_id|end_header_id|eot_id)\|>|\[(?:\/?inst|\/(?:system|developer|assistant|user|tool))\]|(?:^|\n)[ \t]*(?:["'“‘][ \t]*)?\[(?:system|developer|assistant|user|tool)\]|\[(?:system|developer|assistant|user|tool)\][ \t]*:|[:;?!.。：；？！][ \t]*\[(?:system|developer|assistant|user|tool)\][ \t]+(?=[A-Za-z0-9\p{L}])|<<\/?sys>>|(?:^|\n)[ \t]*(?:system|developer|assistant|tool)[ \t]*:/iu],
];

function scan(text: string) {
  const visible = text.replace(HIDDEN, "");
  const normalized = visible.normalize("NFKC").replace(/\r\n?|\u2028|\u2029/gu, "\n").trimStart();
  const hits = new Set<Trigger>();
  if (visible !== text) hits.add("hidden-unicode");
  for (const [trigger, pattern] of rules) {
    if (pattern.test(normalized)) hits.add(trigger);
  }
  // Keep existing structural verdicts and trigger order stable.
  if (!hits.has("role-delimiter")) {
    for (const intent of directiveIntents(normalized)) hits.add(intent);
  }
  return { normalized, hits };
}

function decodeBase64(token: string): string | null {
  const standard = token.replace(/-/gu, "+").replace(/_/gu, "/");
  try {
    const binary = atob(standard);
    if (btoa(binary).replace(/=+$/u, "") !== standard.replace(/=+$/u, "")) return null;
    return utf8.decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  } catch {
    return null;
  }
}

function result(text: string, triggers: Trigger[]): PromptInspection {
  return {
    safe: triggers.length === 0,
    riskScore: Math.min(100, triggers.reduce((total, trigger) => total + weights[trigger], 0)),
    triggers,
    sanitizedText: triggers.length === 0 ? text : "",
  };
}

export class PromptFirewall {
  inspect(input: unknown): PromptInspection {
    if (typeof input !== "string") return result("", ["invalid-text"]);
    if (input.length > MAX_TEXT_LENGTH) return result("", ["text-too-long"]);

    const { normalized, hits } = scan(input);
    // Two UTF-8 bytes (e.g. a soft hyphen) need only three Base64 symbols before padding.
    for (const [token] of normalized.matchAll(/[A-Za-z0-9+/_-]{3,}={0,2}/gu)) {
      const decoded = decodeBase64(token);
      if (!decoded) continue;
      const decodedHits = scan(decoded).hits;
      if (decodedHits.size === 0) continue;
      // Binary data can decode as UTF-8 containing only C0/C1 control bytes.
      if (decodedHits.size === 1 && decodedHits.has("hidden-unicode") &&
          !/\p{Default_Ignorable_Code_Point}/u.test(decoded)) continue;
      hits.add("base64-injection");
      for (const hit of decodedHits) hits.add(hit);
    }
    return result(input, [...hits]);
  }
}
