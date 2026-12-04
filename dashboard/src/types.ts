export const scenarios = {
  normal: "Control purchase",
  overcharge: "Overcharge",
  fake_proof: "Fake proof",
  prompt_injection: "Prompt injection",
} as const;
export type ScenarioName = keyof typeof scenarios;

export interface Decision {
  id: string;
  scenario: ScenarioName;
  agentId: string;
  time: string;
  elapsedMs: number;
  status: "accepted" | "blocked" | "rejected" | "error";
  rule: string;
  firewallRules?: string[];
  http: number[];
  signatures?: number;
  amount?: string;
  settlementTx?: string;
  settlementGas?: number;
  validationTx?: string;
  validationGas?: number;
  verifierGas?: number;
  nativeValid?: boolean;
  onchainValid?: boolean;
  feedbackTx?: string;
}

export interface AgentRow {
  id: string;
  uri: string;
  wallet: string;
  reviews: string;
  score: number | null;
}
export interface State {
  chainId: number;
  block: string;
  agents: AgentRow[];
  decisions: Decision[];
  running: ScenarioName | null;
}
