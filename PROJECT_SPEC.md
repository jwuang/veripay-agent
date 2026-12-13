# PROJECT_SPEC.md — VeriPay-Agent
> **Verifiable, Policy-Guarded Autonomous AI Agent Micropayment Stack**
> Combining **x402 v2 (HTTP 402 Micropayments)** + **ERC-8004 (Trustless Agent Registries)** + **EZKL (Halo2 zkML)** + **Deterministic Security Guardrails**.

---

## 0. Project Mission & Strict Rules for AI Coding Agents

### 0.1 Mission & Context
This repository is an engineering & research portfolio project built by a CS undergraduate applying to **HKU MSc(CompSc) — AI & Decentralized Technologies (AIDT)**. It must demonstrate genuine Computer Science rigor: clean system architecture, deterministic security engineering, real cryptographic verification, and reproducible quantitative benchmarks.

### 0.2 Hard Engineering Rules (NON-NEGOTIABLE)
1. **NO FAKE MOCKS IN FINAL BENCHMARKS**: All zkML proofs, Halo2 EVM verifications, EIP-3009 payment signatures, and adversarial firewall tests must execute real cryptographic/protocol logic (using local Anvil EVM for fast CI/benchmarks and Base Sepolia for live testnet verification). **NEVER fabricate or hardcode benchmark numbers.**
2. **NO DEPRECATED PACKAGES**: Do NOT install legacy v1 `x402` npm package. Strictly use **x402 v2 modular packages**: `@x402/core`, `@x402/evm`, `@x402/express`, `@x402/fetch`.
3. **PHASE-GATED EXECUTION**: Implement **one Phase at a time**. At the end of each Phase, you MUST run all listed verification commands, show real terminal outputs, and wait for human approval before moving to the next Phase.
4. **FAIL-CLOSED SECURITY DESIGN**: The Policy Guardrail (`packages/guardrail`) must NEVER rely on an LLM to authorize wallet spending. Budget limits, allowlists, and replay checks must be deterministic TypeScript logic.
5. **SECRET HYGIENE**: Never commit private keys, API keys, or `.env` files. Provide `.env.example` with Anvil default test keys clearly marked as `LOCAL_ANVIL_ONLY`. Never send real mainnet transactions.
6. **TEACH-AS-YOU-BUILD**: The human developer has strong CS fundamentals (Python/TS/C++/C) but is new to Web3 terminology. At the end of every Phase, provide a concise plain-CS explanation of the new Web3/ZK concepts introduced in that Phase and how the files connect.

---

## 1. Problem Statement & System Architecture

### 1.1 Research & Engineering Problems Addressed
When autonomous AI Agent A hires AI Agent B via pay-per-call HTTP micropayments (`x402`), two fundamental CS trust vulnerabilities emerge:
1. **Server-Side Model Substitution (Compute Integrity)**: Agent B charges USDC for a specialized DeFi credit-risk neural network, but could silently return fake or cheap-heuristic outputs.
   - *Solution*: Agent B runs inference through **EZKL (Halo2 zk-SNARK)** and returns `(prediction, zk_proof, evm_calldata)` verified cryptographically off-chain and on-chain (`Halo2Verifier.sol`), with results recorded to an **ERC-8004 `ValidationRegistry`**.
2. **Client-Side Wallet Draining & Indirect Prompt Injection (Execution Safety)**: A malicious server can return inflated HTTP 402 payment quotes, unauthorized recipient addresses, or embed indirect prompt injections inside API responses to hijack Agent A into signing draining transfers.
   - *Solution*: A deterministic **Policy Guardrail & Prompt-Injection Firewall** middleware intercepts the `402 PaymentRequired` payload *before* EIP-3009 signing and sanitizes/validates server responses *before* feeding them back to the LLM planner, downgrading malicious servers via **ERC-8004 `ReputationRegistry`**.

### 1.2 End-to-End Architecture

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  packages/client-agent (TypeScript)                                       │
│   Agent Orchestrator (Rule-based or OpenAI-compatible LLM Tool Loop)      │
│      ├── 1. Query ERC-8004 Identity & Reputation Registries               │
│      └── 2. Call Paid Inference via packages/guardrail                    │
│               ├── Pre-Sign Gate: PolicyEngine (budget, allowlist, rep)    │
│               ├── Payment Signer: @x402/core + @x402/evm (EIP-3009)       │
│               ├── Post-Response Gate: Prompt-Injection Firewall           │
│               └── Integrity Gate: Verify zkProof -> Update ERC-8004 Rep   │
└───────────────────────────────┬─────────────────────────────▲─────────────┘
                                │ HTTP + x402 v2 Headers      │ JSON + Proof
                                ▼                             │
┌─────────────────────────────────────────────────────────────┴─────────────┐
│  packages/server-gateway (TypeScript + Express + @x402/express)           │
│   • paymentMiddleware verifies/settles USDC via Facilitator               │
│   • Routes requests to Python zkML engine; supports fault-injection mode  │
│     (e.g., ?attack=overcharge|prompt_injection|fake_proof) for benchmarks │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ Internal HTTP (127.0.0.1:8000)
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│  zkml-service (Python 3.11 + FastAPI + PyTorch + EZKL)                    │
│   • Lightweight DeFi Credit/Liquidation Risk MLP (ONNX opset 10)          │
│   • Generates witness, Halo2 zk-SNARK proof, and EVM verification calldata│
└───────────────────────────────────────────────────────────────────────────┘
                                │ EVM ABI / Calldata
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│  contracts (Solidity ^0.8.24 + Foundry: Local Anvil / Base Sepolia)       │
│   • MockUSDC.sol (EIP-3009 TransferWithAuthorization, local Anvil only)   │
│   • ERC8004IdentityRegistry.sol (ERC-721 agentId + agentURI)              │
│   • ERC8004ReputationRegistry.sol (feedback scores + anti-self-rating)    │
│   • ERC8004ValidationRegistry.sol (cryptographic validation records)      │
│   • Halo2Verifier.sol (auto-generated by EZKL)                            │
│   • ZkValidationHook.sol (calls Halo2Verifier -> logs ValidationRegistry) │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Monorepo Directory Structure & Tech Stack

### 2.1 Directory Layout
```text
veripay-agent/
├── PROJECT_SPEC.md
├── README.md
├── .env.example
├── .gitignore
├── package.json                 # Root pnpm workspace scripts
├── pnpm-workspace.yaml
├── docker-compose.yml           # Optional one-command local orchestration
├── contracts/                   # Foundry project (Solidity)
│   ├── foundry.toml
│   ├── src/
│   │   ├── MockUSDC.sol
│   │   ├── erc8004/
│   │   │   ├── IdentityRegistry.sol
│   │   │   ├── ReputationRegistry.sol
│   │   │   └── ValidationRegistry.sol
│   │   ├── Halo2Verifier.sol    # Generated by zkml-service/setup_ezkl.py
│   │   └── ZkValidationHook.sol
│   ├── test/
│   │   ├── ERC8004.t.sol
│   │   ├── MockUSDC.t.sol
│   │   └── ZkValidationHook.t.sol
│   └── script/
│       └── DeployLocal.s.sol
├── packages/
│   ├── shared/                  # Shared Zod schemas, ABIs, network config
│   ├── guardrail/               # ★ Core Security Middleware (PolicyEngine + Firewall)
│   │   ├── src/
│   │   │   ├── types.ts
│   │   │   ├── policyEngine.ts
│   │   │   ├── spendLedger.ts
│   │   │   ├── promptFirewall.ts
│   │   │   └── guardedFetch.ts
│   │   └── test/
│   │       ├── policyEngine.test.ts
│   │       └── promptFirewall.test.ts
│   ├── local-facilitator/       # Self-hosted x402 v2 Facilitator for Anvil (/verify, /settle, /supported)
│   ├── server-gateway/          # Express + @x402/express paid inference gateway
│   └── client-agent/            # Autonomous agent runner (discovery -> pay -> verify -> rate)
├── zkml-service/                # Python 3.11 + uv
│   ├── pyproject.toml
│   ├── src/
│   │   ├── model.py             # DeFi Risk MLP definition & synthetic dataset generator
│   │   ├── train_and_export.py  # Train PyTorch MLP & export ONNX (opset 10)
│   │   ├── ezkl_utils.py        # Safe async/sync wrapper + artifact path management
│   │   ├── setup_ezkl.py        # End-to-end deterministic EZKL pipeline + Verifier.sol export
│   │   └── app.py               # FastAPI server (/health, /infer-and-prove, /verify)
│   ├── tests/
│   │   └── test_zkml_pipeline.py
│   └── artifacts/               # Git-ignored binary artifacts (.onnx, .ezkl, .key, .srs)
├── benchmarks/
│   ├── adversarial_cases.json   # >= 60 structured adversarial test payloads
│   ├── run_security_bench.ts    # Evaluates Guardrail precision/recall/FPR & latency overhead
│   ├── run_zkml_bench.py        # Sweeps scales/logrows/model sizes -> latency, RAM, accuracy, gas
│   ├── plot_results.py          # Generates publication-quality matplotlib PNG charts
│   └── results/                 # Output CSV/JSON + PNG plots
├── dashboard/                   # Vite + React + TypeScript + Recharts monitoring UI
└── docs/
    └── TECHNICAL_REPORT.md      # Concise 2-3 page academic-style technical report
```

### 2.2 Required Packages & Tooling
- **Runtime**: Node.js >= 22.13 (built-in SQLite for Phase 8), `pnpm` >= 9, Python 3.11 + `uv`, Foundry (`forge`, `anvil`, `cast`).
- **TypeScript Dependencies**:
  - Protocol & Web3: `@x402/core`, `@x402/evm`, `@x402/express`, `@x402/fetch`, `viem`
  - Server & Validation: `express`, `cors`, `zod`, `dotenv`
  - Testing & Dev: `typescript`, `tsx`, `vitest`, `@types/express`, `@types/cors`
- **Python Dependencies (`zkml-service/`)**:
  - `torch`, `onnx`, `ezkl`, `fastapi`, `uvicorn`, `pydantic`, `numpy`, `scikit-learn`, `pandas`, `matplotlib`, `pytest`, `httpx`
- **Solidity Dependencies (`contracts/`)**:
  - `OpenZeppelin/openzeppelin-contracts` (via `forge install`)

---

## 3. Core Interface Contracts & Schemas

### 3.1 Dual-Mode Network Configuration (`NETWORK_MODE`)
The entire system MUST support two clean runtime modes via `.env`:
- `NETWORK_MODE=local` (Default for development, CI, and Benchmarks):
  - RPC: `http://127.0.0.1:8545` (Anvil), CAIP-2: `eip155:31337`
  - Token: Locally deployed `MockUSDC` (6 decimals, implements EIP-3009 `transferWithAuthorization`)
  - Facilitator: `packages/local-facilitator` running at `http://127.0.0.1:4020`
- `NETWORK_MODE=base-sepolia` (For live testnet demo & Basescan proof links):
  - RPC: Base Sepolia RPC, CAIP-2: `eip155:84532`
  - Token: Base Sepolia USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`)
  - Facilitator: `https://x402.org/facilitator` (or configurable `X402_FACILITATOR_URL`)

### 3.2 Paid Inference API Contract (`POST /api/v1/risk-score`)
- **Request Body** (12 normalized DeFi wallet features):
```json
{
  "walletAddress": "0x1234...abcd",
  "features": [0.42, 0.85, 0.12, 0.0, 0.67, 0.31, 0.90, 0.15, 0.05, 0.44, 0.23, 0.78],
  "requireZkProof": true
}
```
- **Unpaid Response**: `HTTP 402 Payment Required` with standard x402 v2 payment requirements (`scheme: "exact"`, `network`, `payTo`, `price`/`amount`, `asset`).
- **Paid Response (`HTTP 200 OK`)**:
```json
{
  "requestId": "uuid-v4",
  "agentId": 1,
  "prediction": {
    "riskClass": 0,
    "riskLabel": "LOW_RISK",
    "probabilities": [0.87, 0.13]
  },
  "zk": {
    "modelCommitment": "0x...",
    "proofHex": "0x...",
    "calldataHex": "0x...",
    "publicInstances": ["..."],
    "provingTimeMs": 1420
  },
  "settlementTxHash": "0x...",
  "advisoryNote": "Standard credit assessment summary."
}
```

### 3.3 Policy Guardrail Configuration (`packages/guardrail`)
```typescript
export interface PolicyConfig {
  allowedNetworks: string[];            // e.g. ["eip155:31337", "eip155:84532"]
  allowedAssets: `0x${string}`[];       // USDC contract addresses only
  allowedRecipients?: `0x${string}`[];  // Optional strict allowlist
  blockedRecipients: `0x${string}`[];   // Denylist (auto-populated on fraud detection)
  requireErc8004Registration: boolean;  // Verify payTo maps to registered agentId
  minReputationScore: number;           // e.g. >= 60 (on 0-100 scale)
  maxSingleRequestUsd: number;          // e.g. 0.05 USDC
  maxHourlySpendUsd: number;            // Rolling 1-hour cap, e.g. 0.50 USDC
  maxDailySpendUsd: number;             // Rolling 24-hour cap, e.g. 2.00 USDC
  requireZkVerification: boolean;       // Reject & penalize if zkProof fails
  enablePromptFirewall: boolean;        // Scan/quarantine untrusted string fields
}
```

### 3.4 Solidity Contracts Minimal Interfaces (`contracts/src/`)
1. **`IdentityRegistry.sol`** (ERC-721 based on ERC-8004):
   - `register(string calldata agentURI) external returns (uint256 agentId)`
   - `setAgentWallet(uint256 agentId, address wallet) external`
   - `getAgentByWallet(address wallet) external view returns (uint256 agentId, string memory uri, bool exists)`
2. **`ReputationRegistry.sol`** (based on ERC-8004):
   - `submitFeedback(uint256 agentId, uint8 score, string calldata tag, bytes32 paymentRef) external` (MUST revert if `msg.sender` is the owner/wallet of `agentId` to prevent self-rating!)
   - `getReputationSummary(uint256 agentId) external view returns (uint256 count, uint256 averageScore)`
3. **`ValidationRegistry.sol` & `ZkValidationHook.sol`**:
   - `verifyAndRecord(uint256 agentId, bytes32 requestHash, bytes calldata ezklCalldata) external returns (bool valid)`
   - Calls `Halo2Verifier.sol` via low-level `staticcall(ezklCalldata)`, decodes boolean result, and writes an immutable validation record to `ValidationRegistry` (emitting `ValidationRecorded(agentId, requestHash, valid, gasUsed)`).

---

## 4. Known Technical Pitfalls & Mandatory Workarounds

The AI Coding Agent MUST apply these verified workarounds proactively:

1. **EZKL Async vs Sync API Variance**:
   - Depending on EZKL version and OS, functions like `ezkl.calibrate_settings`, `ezkl.get_srs`, `ezkl.gen_witness`, and `ezkl.create_evm_verifier` may return an awaitable coroutine or a direct value.
   - **Mandatory Fix**: Implement `async def maybe_await(val)` in `zkml-service/src/ezkl_utils.py` (`return await val if inspect.isawaitable(val) else val`) and invoke all EZKL calls through it.
2. **EZKL On-Chain Verification Revert Bug**:
   - **NEVER** manually ABI-encode `(proof, instances)` with `eth_abi` to call `Halo2Verifier.sol`; it frequently reverts on-chain even when local `ezkl.verify()` returns `True`.
   - **Mandatory Fix**: Always generate EVM calldata via `ezkl.encode_evm_calldata(proof_path, calldata_path)` and pass those exact bytes directly to `Halo2Verifier` (`verifier.staticcall(ezklCalldata)`).
3. **EZKL Artifact Alignment Rule**:
   - `setup_ezkl.py` must clean and regenerate `network.compiled`, `settings.json`, `pk.key`, `vk.key`, and `Halo2Verifier.sol` atomically in a single script run to guarantee the Verifying Key (VK) matches the deployed Solidity verifier.
4. **ZK-Friendly Model Sizing**:
   - Default production model: 2-hidden-layer PyTorch MLP (`12 -> 32 -> 16 -> 2`, `ReLU`, exported with `opset_version=10`, static batch size `1`). Keep default `logrows` <= 15 so single-request CPU proving completes in ~1–5 seconds.
5. **x402 v2 Custom Token on Local Anvil (`eip155:31337`)**:
   - Default x402 `$0.01` string pricing maps to known network USDC addresses. On local Anvil (`eip155:31337`), explicitly configure the `accepts` asset address and EIP-712 domain (`name: "MockUSDC"`, `version: "2"`) matching `MockUSDC.sol`.
   - For the self-hosted `packages/local-facilitator`, use `@x402/evm` (`toFacilitatorEvmSigner` + `ExactEvmScheme` from `@x402/evm/exact/facilitator`) exposing standard `/supported`, `/verify`, and `/settle` endpoints.

---

## 5. Phased Execution Plan (Onion-Peeling Order: Familiar CS -> Web3)

> **Execution Order Rationale**: Start with pure TypeScript and pure Python (zero Web3 friction) to verify core security & ML logic first, then layer Foundry/ERC-8004/x402 on top.

### Phase 0: Workspace Bootstrap & Tooling Verification
- **Tasks**:
  1. Check local installations of `node`, `pnpm`, `python3`, `uv`, `forge`, `anvil`. Report any missing tools with exact install commands.
  2. Initialize monorepo structure (`pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`).
  3. Initialize `zkml-service/` with `uv` and `contracts/` with `forge init --no-commit`.
- **Verification**:
  - `pnpm -r --if-present run typecheck` succeeds.
  - `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"` succeeds.
  - `cd contracts && forge --version && anvil --version` succeeds.
- **Explain-to-Human**: Explain how pnpm workspaces, uv, and Foundry isolate TS/Python/Solidity environments.

### Phase 1: Pure TypeScript Core — Policy Guardrail & Prompt-Injection Firewall
- **Tasks**:
  1. Implement `packages/shared` (Zod schemas for `PolicyConfig`, `RiskRequest`, `RiskResponse`, `PaymentQuote`).
  2. Implement `packages/guardrail`:
     - `spendLedger.ts`: Rolling 1-hour & 24-hour spend tracker + nonce/requestId replay guard.
     - `policyEngine.ts`: Deterministic pre-sign evaluator checking network allowlist, asset allowlist, denylist, single-tx cap, rolling window caps, and ERC-8004 reputation threshold (accepting an injectable reputation lookup interface).
     - `promptFirewall.ts`: Multi-layer indirect prompt-injection detector for untrusted API text fields (`advisoryNote`, error messages, headers): detects instruction override patterns, wallet/transfer hijacking directives, hidden Unicode/zero-width obfuscation, base64-encoded payloads, and structural delimiter escapes; outputs `{ safe: boolean, riskScore: number, triggers: string[], sanitizedText: string }`.
  3. Write comprehensive Vitest unit tests covering >= 20 positive & adversarial edge cases.
- **Verification**:
  - `pnpm --filter @veripay/guardrail test` passes 100%.
- **Explain-to-Human**: Explain Fail-Closed security design and why authorization must live outside the LLM context window.

### Phase 2: Pure Python Core — DeFi Risk MLP & EZKL zkML Service
- **Tasks**:
  1. In `zkml-service/src/model.py`, create a realistic synthetic DeFi wallet risk dataset generator (12 interpretable features: wallet age, collateral ratio, liquidation count, borrow utilization, etc., with non-linear risk labels + deterministic random seed `42` for reproducibility) and train a PyTorch MLP (`12 -> 32 -> 16 -> 2`), logging test accuracy & AUC.
  2. Export `network.onnx` (`opset_version=10`) and write `setup_ezkl.py` to execute the full EZKL pipeline (`gen_settings` -> `calibrate_settings` -> `compile_circuit` -> `get_srs` -> `setup` -> test `gen_witness`/`prove`/`verify` -> `create_evm_verifier` outputting `contracts/src/Halo2Verifier.sol` -> `encode_evm_calldata`).
  3. Build `zkml-service/src/app.py` (FastAPI) exposing `/health`, `/infer-and-prove`, and `/verify`, plus a `tamper_proof: bool` test flag to simulate a dishonest server for security tests.
  4. Write `pytest` tests verifying both valid proofs (`verified=True`) and tampered proofs (`verified=False`).
- **Verification**:
  - `cd zkml-service && uv run python src/train_and_export.py && uv run python src/setup_ezkl.py` succeeds and generates `contracts/src/Halo2Verifier.sol`.
  - `cd zkml-service && uv run pytest -v` passes 100%.
- **Explain-to-Human**: Explain ONNX quantization, Halo2 circuits, Witness vs Proof vs Verifying Key in plain compiler analogies.

### Phase 3: On-Chain Trust Layer — Foundry, MockUSDC, ERC-8004 & On-Chain ZK Verification
- **Tasks**:
  1. Implement `contracts/src/MockUSDC.sol` (ERC-20 with 6 decimals + EIP-712 + EIP-3009 `transferWithAuthorization`).
  2. Implement ERC-8004 registries in `contracts/src/erc8004/`: `IdentityRegistry.sol`, `ReputationRegistry.sol` (with strict anti-self-rating check), and `ValidationRegistry.sol`.
  3. Implement `contracts/src/ZkValidationHook.sol` integrating the EZKL-generated `Halo2Verifier.sol` with `ValidationRegistry.sol` via `staticcall(ezklCalldata)`.
  4. Write Forge tests (`ERC8004.t.sol`, `MockUSDC.t.sol`, `ZkValidationHook.t.sol` — loading the real hex calldata generated in Phase 2 via `vm.readFile` and asserting both valid proof acceptance and mutated proof rejection!).
  5. Write `contracts/script/DeployLocal.s.sol` exporting deployed contract addresses to a JSON manifest (`contracts/deployments/local.json`).
- **Verification**:
  - `cd contracts && forge test -vv --gas-report` passes 100%, printing real on-chain verification gas cost for `Halo2Verifier`.
- **Explain-to-Human**: Explain EIP-3009 gasless authorization signatures, ERC-8004 registries, and what the Forge gas report numbers mean.

### Phase 4: Full-Stack Protocol Wiring — x402 v2 Local Facilitator, Gateway & Client Agent
- **Tasks**:
  1. Build `packages/local-facilitator`: minimal Express server wrapping `@x402/evm` Facilitator scheme against local Anvil + `MockUSDC`, exposing `/supported`, `/verify`, and `/settle`.
  2. Build `packages/server-gateway`: Express server protected by `@x402/express` (`paymentMiddleware` + `x402ResourceServer` + `ExactEvmScheme`) forwarding paid requests to `zkml-service` (`http://127.0.0.1:8000/infer-and-prove`). Support fault-injection headers/query flags (`overcharge`, `fake_proof`, `prompt_injection`) for reproducible demos & benchmarks.
  3. Complete `packages/guardrail/src/guardedFetch.ts` wrapping `@x402/core/client` + `@x402/core/http` + `ExactEvmScheme` so `policyEngine.evaluate()` executes strictly *before* `createPaymentPayload()`, and `promptFirewall.inspect()` + zkProof verification execute *after* receiving the 200 response.
  4. Build `packages/client-agent`: end-to-end CLI demo orchestrating:
     - Discover Provider Agent via ERC-8004 `IdentityRegistry` & check `ReputationRegistry`
     - Call paid `/api/v1/risk-score` via `guardedX402Fetch`
     - Verify proof on-chain via `ZkValidationHook.verifyAndRecord()`
     - Submit positive feedback on success, or slash/report low score + add to local denylist on fake proof / prompt injection!
  5. Add a root E2E integration script (`pnpm run demo:local`) that boots Anvil, deploys contracts, runs happy path + 3 attack scenarios, and exits 0 only if all assertions pass.
- **Verification**:
  - `pnpm run demo:local` runs end-to-end with real Anvil transactions, real x402 EIP-3009 settlement, real EZKL on-chain verification, and real Guardrail attack blocking.
- **Explain-to-Human**: Walk through one complete packet trace from HTTP 402 -> EIP-3009 signature -> Facilitator settle -> zkProof -> on-chain ValidationRegistry.

### Phase 5: Quantitative Benchmarks & Publication-Ready Plots (HKU Portfolio Core!)
- **Tasks**:
  1. **Benchmark 1 — zkML Pareto Trade-Off Sweep (`benchmarks/run_zkml_bench.py`)**:
     - Sweep at least 6 configurations across model complexity (`Small: 12->16->8->2`, `Medium: 12->32->16->2`, `Large: 12->64->32->2`) and EZKL calibration targets (`"resources"` vs `"accuracy"`).
     - Measure real values for: **PyTorch vs Quantized Circuit Accuracy/AUC degradation, Proving Latency (ms), Peak RAM (MB), Proof Size (bytes), and On-Chain Verification Gas** (measured via `forge test` / `eth_estimateGas` on Anvil).
     - Save raw results to `benchmarks/results/zkml_bench.csv`.
  2. **Benchmark 2 — Adversarial Security & Guardrail Overhead (`benchmarks/run_security_bench.ts`)**:
     - Curate `benchmarks/adversarial_cases.json` with **>= 80 labeled test cases** spanning 5 categories: (a) Benign requests (20), (b) Overcharging / Budget Drain / Unregistered Payee (20), (c) Indirect Prompt Injection in response payloads (20), (d) Model Substitution / Tampered ZK Proofs (10), (e) Replay / Wrong-Network / Wrong-Asset attacks (10).
     - Run all cases against an **Unprotected x402 Client (Baseline)** vs **VeriPay Guarded Client**.
     - Compute **Attack Block Rate (Recall), False Positive Rate (FPR), Precision, F1, and Latency Overhead (p50 / p95 ms)**.
     - Save raw results to `benchmarks/results/security_bench.json`.
  3. **Plotting (`benchmarks/plot_results.py`)**:
     - Generate 3 clean, high-DPI charts saved in `benchmarks/results/`:
       - `fig1_zkml_tradeoff.png` (Proving Latency & Gas vs Model/Calibration Config)
       - `fig2_security_comparison.png` (Baseline vs VeriPay Block Rate by Attack Category)
       - `fig3_latency_breakdown.png` (Stacked bar: ERC-8004 lookup + Policy Gate + x402 Settle + zkML Prove + On-Chain Verify)
- **Verification**:
  - Re-running benchmark scripts reproduces CSV/JSON files and PNG charts cleanly with zero errors.
- **Explain-to-Human**: Help interpret the real trade-off curves and highlight 2–3 insightful CS takeaways to mention in the HKU Personal Statement.

### Phase 6: Visualization Dashboard, Technical Report & Base Sepolia Testnet Verification
- **Tasks**:
  1. Build `dashboard/` (Vite + React + TS + Recharts): a clean live inspector connecting to local Anvil / gateway event logs showing:
     - Registered ERC-8004 Agents & live Reputation scores
     - Payment & Guardrail audit log (Allowed vs Blocked with exact rule triggered)
     - Embedded Benchmark charts & interactive "Simulate Attack" buttons (Overcharge / Fake Proof / Prompt Injection).
  2. Write `docs/TECHNICAL_REPORT.md` (concise English academic report: *Abstract, Motivation & Threat Model, System Architecture, Implementation Details, Experimental Evaluation [referencing real Phase 5 tables/charts], Limitations & Future Work*).
  3. Polish root `README.md` with architecture diagram, quickstart commands, benchmark summary tables, and links to real **Base Sepolia** testnet verification tx hashes (once the human provides testnet faucet ETH/USDC in `.env` for the optional live testnet script `pnpm run deploy:sepolia`).
- **Verification**:
  - `pnpm --filter @veripay/dashboard build` succeeds.
  - All unit, Forge, pytest, and E2E tests pass in a clean run.

---

## 6. Final Deliverables Checklist (HKU AIDT Portfolio Standard)
- [ ] Clean Git history with logical commits per Phase (no committed secrets or multi-MB `.srs`/`.key` binaries).
- [ ] One-command reproducible local E2E demo (`pnpm run demo:local`).
- [ ] All tests passing: Vitest (`guardrail`), Pytest (`zkml-service`), Foundry (`contracts`).
- [ ] Real, reproducible benchmark data & 3 publication-quality PNG figures in `benchmarks/results/`.
- [ ] Concise English `docs/TECHNICAL_REPORT.md` + polished `README.md`.
- [ ] (Optional bonus) At least 1 verified Base Sepolia deployment & `ZkValidationHook` verification transaction link in `README.md`.
