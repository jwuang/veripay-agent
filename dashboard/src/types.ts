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
  paymentRef?: string;
}

export const escrowScenarios = {
  valid: "Valid proof",
  mutated: "Mutated proof",
  unrelated: "Other inputs",
  timeout: "Expired order",
} as const;
export type EscrowScenarioName = keyof typeof escrowScenarios;

export interface EscrowOrder {
  id: string;
  scenario: EscrowScenarioName;
  agentId: string;
  time: string;
  elapsedMs?: number;
  deadline?: string;
  status: "released" | "refunded" | "funded" | "unconfirmed" | "error";
  orderId?: string;
  amount: string;
  buyerDelta?: string;
  providerDelta?: string;
  approvalTx?: string;
  approvalGas?: number;
  fundingTx?: string;
  fundingGas?: number;
  resolutionTx?: string;
  resolutionGas?: number;
  verifierGas?: number;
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
  escrowAddress: string | null;
  escrowOrders: EscrowOrder[];
  runningEscrow: EscrowScenarioName | null;
}
