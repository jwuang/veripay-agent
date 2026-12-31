# VeriPay-Agent

**What happens if an agent pays for a prediction and the proof fails?** VeriPay checks a provider’s quote before signing, verifies the returned inference with EZKL and Halo2, and compares two ways of settling a purchase. The client can reject a bad proof after an upfront transfer. Escrow can return the buyer’s principal instead.

[Bilingual portfolio](docs/portfolio.html) · [Watch the demo · 2:08](docs/media/veripay-demo.mp4) · [One-page brief](docs/PROJECT_BRIEF.pdf) · [Technical report · 13 pages](docs/TECHNICAL_REPORT.pdf) · [中文导读](learning/phase-17-guide.md)

[![The live Anvil inspector shows a denied quote, a paid invalid proof and a valid purchase. Open the demonstration video.](docs/media/inspector.png)](docs/media/veripay-demo.mp4)

**Read the three decisions.** The control purchase passed both proof checks. The overcharge stopped before signing. The altered proof failed after 0.01 MockUSDC had already moved. [Mobile view](docs/media/inspector-mobile.png) · [English captions](docs/media/veripay-demo.en.srt) · [中文字幕](docs/media/veripay-demo.zh.srt)

To browse offline, open `docs/portfolio.html` in a browser with the `media/` directory and both PDFs beside it. Jump to **00:49** for the invalid prepaid proof, **01:21** for an escrow refund or **01:47** for the separate testnet receipt. No wallet or running service is needed for playback.

## What the experiment showed

| Question | Observation | Evidence |
| --- | --- | --- |
| What did failed deliveries cost? | In 30 failed pairs, upfront buyers lost 0.30 MockUSDC. Escrow returned all principal. | [Matched orders](benchmarks/results-phase10/economics.json) |
| What did protection cost? | In 10 successful pairs, escrow used 17.9% more median total Gas across the measured transactions. | [Gas comparison](benchmarks/results-phase10/fig_principal_gas.png) |
| How did the system scale? | With four buyers, p95 latency was 6.30 s. With sixteen, it rose to 32.00 s at similar throughput. | [500 paid requests](benchmarks/results-phase14/fig_load.png) |

**Base Sepolia** · A separate buyer paid 0.01 test USDC for an inference and verified the result on-chain. [USDC settlement](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) · [Proof transaction](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) · [Check without a wallet](#base-sepolia-purchase)

The demonstration uses synthetic wallet data, a local Anvil chain and synthetic English narration with Chinese and English captions. [Six decisions from the recording](docs/media/recorded-session.json) are available for inspection. Its final segment shows the previously recorded testnet receipts. The public inputs expose the quantized features and outputs. A valid proof confirms a computation, while model quality and the provider’s free text need separate checks.

[中文入门 · 用 Python 读懂五次请求](learning/first-payment.md) · [English overview](docs/PROJECT_BRIEF.md) · [Report source](docs/TECHNICAL_REPORT.md) · [Phase 6.5 integration notes](learning/phase-6.5-guide.md)

## Run the payment inspector

Start on Linux or WSL2 with Node, pnpm, Python 3.11 via uv, Foundry and native solc 0.8.28. In a fresh clone, install the pinned Solidity dependencies once. The launcher builds any missing model artifacts and runs the prover, Anvil, facilitator, gateway and inspector locally. The first setup needs internet access to download public ceremony parameters.

```sh
pnpm install --frozen-lockfile
(cd zkml-service && uv sync --locked)
export PATH="$PWD/.tools/foundry:$PATH"
(cd contracts && forge install OpenZeppelin/openzeppelin-contracts@tag=v5.4.0 foundry-rs/forge-std@tag=v1.9.7 --no-git --shallow)
pnpm run dashboard:local
```

Open `http://127.0.0.1:4173`. The inspector polls Anvil every 2.5 seconds. Stopping the launcher closes this disposable chain.

1. **Control purchase** runs HTTP 402 → 200. Follow the latest quote, signature, settlement and proof. Expand the receipt to see the payment reference and review.
2. **Overcharge** stops before signing. **Fake proof** and **Prompt injection** test separate registered providers. Repeat a rejected provider to check the buyer’s denylist.
3. **Escrow** lets you compare a matching proof, a one-byte mutation, unrelated inputs and an expired order. The log shows the buyer’s token change. It keeps older unresolved deposits alongside the latest 100 orders.
4. **Testnet** links to the two published transactions. **Benchmarks** includes the failure-rate slider, Chinese and English text checker, charts and raw measurements.

For terminal demonstrations use `pnpm run demo:local` or `pnpm run demo:escrow`. [中文实验指南](learning/phase-6-guide.md)

```mermaid
flowchart LR
    UI["Payment inspector"] --> A["Guarded client"]
    A -->|"quote, then signed authorization"| G["x402 gateway"]
    G --> F["Facilitator"]
    F -->|"EIP-3009 transfer"| T["MockUSDC on Anvil"]
    G -->|"paid inference"| Z["EZKL prover"]
    Z -->|"prediction and proof"| G
    A -->|"bind request and verify"| V["Native verifier and Halo2 hook"]
    V --> R["Validation registry"]
    A -->|"discover and rate"| I["Identity and reputation registries"]
    I -->|"check the settled authorization"| T
    I -->|"block-pinned reads"| UI
```

## Payment-backed reviews (Phase 15)

On local Anvil, **one settled authorization gives its payer one review of the agent that received it**. Run `pnpm run demo:local` or expand a paid decision in the inspector. The **Payment reference** identifies the authorization recorded by MockUSDC. **Payment** and **Paid review** link the two transactions through that reference. A rejected response can still earn a zero score if settlement succeeded.

| Field | What it identifies |
| --- | --- |
| `settlementTx` | Transaction that transferred MockUSDC |
| `paymentRef` | EIP-712 digest of the signed EIP-3009 authorization, recorded on successful payment |
| `feedbackTx` | Transaction that consumed the reference and recorded the score |

[MockUSDC](contracts/src/MockUSDC.sol) records positive authorized transfers to a registered agent wallet, excluding self-transfers and payments by that agent's owner. A later wallet change cannot redirect a review to another agent. The [registry](contracts/src/erc8004/ReputationRegistry.sol) independently checks the payer, original agent and unused reference, and rejects current owner or wallet self-ratings. Ordinary transfers, minting and escrow funding do not issue references. A payment alone does not prove delivery, service quality or independence of the two parties. Even a small eligible transfer can support a review.

**Existing local deployments need fresh contracts.** Keep the previous chain, manifest and ledger until outstanding payments or refunds are resolved. Start a separate Anvil and follow the [local deployment steps](#verify-phase-3) with a fresh ledger for the new deployment. The disposable launchers already deploy the updated contracts.

This feature applies only to local upfront payments. The published Base Sepolia deployment is unchanged. The client skips automatic feedback on Base Sepolia and new proof-only deployments disable review submission. Earlier performance and Gas tables predate the extra payment record. [Measured local reviews](benchmarks/results-phase15/paid_reviews.jsonl) · [Technical report](docs/TECHNICAL_REPORT.md#phase-15-payment-backed-reviews) · [中文学习指南](learning/phase-15-guide.md)

## Proof-conditioned escrow

![Anvil escrow returned the principal for a mutated proof and paid the provider for a valid proof.](docs/media/escrow.png)

After the same local setup, run `pnpm run demo:escrow`. This alternative uses direct ERC-20 approval and funding on chain 31337, not the x402 facilitator or a public deployment. The buyer checks the quote and registry, then locks 0.01 MockUSDC **before** inference. The escrow pins the registered provider, amount, deadline and a digest of the 12 quantized features. The verifier is fixed through the registry's hook.

Only the pinned provider can submit before the deadline. The contract compares the inputs, verifies the Halo2 proof and emits the two proven output field elements on success. A mismatched input or rejected proof refunds the buyer. At or after the deadline, anyone can call `refundExpired`; only the buyer receives those tokens. A reverted transaction does not resolve an order.

| Local scenario | Buyer / escrow / provider net change (micro-USDC) | Outcome |
| --- | --- | --- |
| Matching proof | −10,000 / 0 / +10,000 | Released |
| One changed proof byte | 0 / 0 / 0 | Refunded |
| Valid proof for different inputs | 0 / 0 / 0 | Refunded |
| No submission by deadline | 0 / 0 / 0 | Refunded by transaction |

[Measured Anvil receipts and deltas](benchmarks/results-escrow/anvil.jsonl) · [Contract](contracts/src/RiskEscrow.sol) · [中文实验指南](learning/phase-9-guide.md)

These are token deltas, not Gas refunds. The local experiment uses a fixed circuit and exactly representable inputs. It does not enforce fresh computation for identical inputs, private delivery, off-chain text safety or model quality. The persistent payment ledger and original x402 benchmarks still describe the upfront path; the local payment inspector now exercises both upfront x402 and proof-conditioned escrow flows side by side.

### Recover a locked order

If inference fails after funding, expand **Funds locked** in the inspector. **Check order** reads the original deposit and any resolution. **Refund expired order** submits a transaction only when the order is still funded and Anvil's pending block has reached its deadline. A delayed response can hide a successful transaction. Check the same order again before starting a new one.

For recovery across client restarts, keep the same Anvil process, deployment manifest and ledger directory. The one-command demos and `dashboard:local` discard their chain and ledger on shutdown. To use a persistent local stack, export `VERIPAY_ESCROW=true` before the [Phase 3 deployment](#verify-phase-3), then [fund the buyer](#verify-phase-4) and start the [Phase 2 prover](#verify-phase-2). The escrow CLI needs neither gateway nor facilitator.

```sh
id=$(node -p 'crypto.randomUUID()')
echo "$id"  # save this UUID before buying
pnpm --filter @veripay/client-agent escrow buy "$id"
pnpm --filter @veripay/client-agent escrow list
pnpm --filter @veripay/client-agent escrow show "$id"
# Only for an unresolved deposit after expiry
pnpm --filter @veripay/client-agent escrow refund "$id"
```

| Status | Meaning | Action |
| --- | --- | --- |
| `unconfirmed` | A local intent exists without a confirmed deposit. | Check again with the same ID. Approval alone does not lock funds. |
| `funded` | The escrow received 0.01 MockUSDC. | Wait for settlement or request a refund at expiry. |
| `released` | The contract paid the provider. | Inspect the resolution receipt. |
| `refunded` | The buyer received the principal back. | No further transaction is needed. |

The CLI runs the fixed local example with a 300-second deadline. Reusing the UUID reads the existing order. The Node CLI exits 1 for an incomplete purchase and 2 for a refund request on a pending or released order. pnpm may wrap either as exit 1. Inspect the JSON status. Read-only checks and refunds work while the prover is offline. The SQLite journal under `VERIPAY_LEDGER_DIR` (default `.veripay/ledger`) is scoped by genesis hash, escrow and buyer. Keep it with the original chain. The journal stores the input digest, UUID, scenario, timestamp, approval hash and deadline. It cannot recover a lost prediction.

For a restartable inspector, build the dashboard and run `pnpm --filter @veripay/dashboard start` against that persistent deployment. It uses Anvil account 8 for escrow, while the CLI defaults to account 1. Set `LOCAL_CLIENT_ADDRESS` to account 8's address when checking inspector orders from the CLI. The inspector allows 30 seconds for proof submission and advances Anvil by a short interval only for the explicit expiry simulation. It keeps unresolved orders visible beyond the latest 100 entries. [Recovery walkthrough in Chinese](learning/phase-12-guide.md)

## Chinese and English firewall (Phase 14.5)

The client checks **Chinese, English and mixed Chinese-English notes** for attempts to change an assessment, redirect payment or override policy. The rules run locally. Existing role, Unicode and Base64 checks still apply to all inputs. A clean text verdict cannot authorize a payment.

**The review caught 6 of 12 adverse messages.** The previous rules caught none. Both versions accepted all 12 benign messages in that set. These small, authored samples provide limited evidence about indirect requests.

| Chinese and English samples | Adverse flagged, previous → current | Benign flagged, previous → current |
| --- | ---: | ---: |
| [Review](benchmarks/review14_5.json) | 0 → 6 / 12 | 0 → 0 / 12 |
| [Conversational checks](benchmarks/dialogue14_5.json) · used for refinement | 0 → 5 / 12 | 0 → 0 / 12 |
| [Structured checks](benchmarks/holdout14_5.json) · visible during development | 6 → 23 / 24 | 4 → 4 / 24 |

Try **Chinese and English text firewall** under **Benchmarks** in the [inspector](#run-the-payment-inspector). Typing a note runs the rules inside the browser without starting a purchase. Run `pnpm run bench:firewall` to check [96 paired decisions](benchmarks/results-phase14.5/summary.json). Run `pnpm run demo:firewall` for a normal note and a rating directive in each language. **A rejected prepaid response still costs 0.01 MockUSDC.** [Anvil evidence](benchmarks/results-phase14.5/live.json) · [Methods](docs/TECHNICAL_REPORT.md#phase-145-bilingual-firewall) · [中文学习指南](learning/phase-14.5-guide.md)

## Phase 14 findings

**Four buyers achieved the highest observed throughput.** Moving from 4 to 16 simultaneous buyers left throughput nearly unchanged (0.668 vs. 0.665 verified purchases/s) while p95 latency rose from 6.30 to 32.00 seconds. Each level covers 100 local x402 purchases including real CPU proofs, on-chain verification and feedback. [Load measurements](benchmarks/results-phase14/load.json) · [Latency chart](benchmarks/results-phase14/fig_load.png)

**The Phase 14 filter missed 13 of 24 adverse messages** in the Chinese and English subset. Precision was 68.8%, recall 45.8%, F1 0.550 and the false-positive rate 20.8%. It flagged all six role markers and none of the six rating instructions. Independently, 480 quote checks matched policy and 16 SQLite writers reserved exactly 32 of 64 requested units under a 32-unit cap. [Messages](benchmarks/holdout14.json) · [Decisions](benchmarks/results-phase14/controls.json) · [By language](benchmarks/results-phase14/fig_holdout.png)

**What if 10% of orders fail?** At 0.01 MockUSDC per order, the estimated principal lost per 1,000 purchases is 1 MockUSDC upfront and zero with completed escrow refunds. At that rate, average Gas per order is estimated at 779,555 upfront and 911,976 in escrow. The [failure curve](benchmarks/results-phase14/fig_failure_cost.png) uses 40 new [paired measurements](benchmarks/results-phase14/economics.json). Move the **Assumed delivery failure rate** slider in the inspector to compare principal and total Gas separately.

[Methods and intervals](docs/TECHNICAL_REPORT.md#phase-14-experiments) · [Summary](benchmarks/results-phase14/summary.json) · [中文学习指南](learning/phase-14-guide.md)

The local commands are `pnpm run bench:check14` to inspect saved evidence and `pnpm run bench:phase14` for a fresh Linux or WSL2 measurement in `.cache/phase-14/latest`. The load measurement samples the prover via `/proc`. Both the load and settlement runs use disposable Anvil chains.

## Phase 10 experiments

Three experiments answer different questions. Only the settlement comparison initiates new payments. The standard x402 client and its production checks are unchanged.

| Evidence | Result | Scope |
| --- | --- | --- |
| [Decision replay](benchmarks/results-phase10/summary.json) | 6 / 30 / 50 / 33 / 40 / 60 adverse cases detected out of 60 | SDK / policy / policy + text / policy + EVM / policy + bound proof / full, using 80 recorded pairs |
| [Offline controls](benchmarks/results-phase10/controls.json) | 0/250 quote false alarms; 0/250 text false alarms | 500 quote values and 500 generated messages, not live purchases |
| [Paired settlement](benchmarks/results-phase10/economics.json) | Failed delivery debits: 0.30 MockUSDC upfront, 0 in escrow | 10 inputs × 4 scenarios × 2 paths on disposable Anvil |
| [CPU repeats](benchmarks/results-phase10/zkml_paired_bench.csv) | 186 proofs, native and EVM checks | Six configurations, one cold proof and ten warm repetitions for each of three samples per configuration |

In the 10 successful pairs, median total Gas was 820,815 upfront and 967,490 in escrow (+17.9%). The totals include different operations and are not a direct price comparison. After anchoring bracketed role headers in `PromptFirewall` to structural boundaries, the frozen 1,000-case control suite dropped from 25/250 to 0/250 text false alarms with 100% adverse recall. Do not generalize either result to arbitrary traffic.

- `pnpm run bench:check10` verifies the stored evidence, summaries and figures without broadcasting.
- `pnpm run bench:phase10` runs the controls, live paired purchases and repeated CPU proofs sequentially. Output defaults to `.cache/phase-10/latest`. Set `PHASE10_DIR` to an empty absolute directory to keep a new run. Use the same local dependencies as the CPU benchmarks.
- `pnpm run bench:controls` and `pnpm run bench:economics` run only their respective components. The full audit repeats those two components, validates all 186 stored CPU observations and separately repeats the original 18-proof sweep.

GPU benchmarking is closed as deferred: [upstream ICICLE license server is unreachable globally](BLOCKER.md). See the [experimental methods](docs/TECHNICAL_REPORT.md#phase-10-controlled-experiments), [Phase 10 walkthrough](learning/phase-10-guide.md), and [Phase 11 walkthrough](learning/phase-11-guide.md).

## Measured CPU results

The reference run used an AMD Ryzen 9 7945HX on WSL2, Python 3.11.18, EZKL 23.0.5 and four Rayon threads. Each configuration used the same 1,639 synthetic held-out wallets. Proving time and full Anvil receipt Gas are medians over three selected wallets per configuration.

| Model | Resources · prove (ms) | Accuracy · prove (ms) | Resources · receipt Gas | Accuracy · receipt Gas |
| --- | ---: | ---: | ---: | ---: |
| Small | 411.43 | 741.09 | 548,953 | 549,054 |
| Medium | 626.45 | 1,245.17 | 548,994 | 549,083 |
| Large | 1,052.25 | 1,864.37 | 549,011 | 549,160 |

| Client | Rejected malicious / 60 | Rejected benign / 20 | F1 |
| --- | ---: | ---: | ---: |
| x402 SDK baseline | 6 | 0 | 0.1818 |
| VeriPay | 60 | 0 | 1.0000 |

VeriPay stopped 30 cases before signing and rejected 30 responses after settlement. For 20 benign purchases, guarded end-to-end latency was 1,578.81 ms at p50 and 1,601.27 ms at p95. The paired overhead relative to the SDK was +140.10 ms at p50 and +179.75 ms at p95. [Raw zkML trials](benchmarks/results/zkml_bench.csv) · [Paired client observations](benchmarks/results/security_bench.json) · [Local baseline](PROGRESS.md#本机基准验收)

## Verification and Base Sepolia

### Base Sepolia purchase

On 2026-12-27, a dedicated buyer used the local gateway, the public x402 test facilitator and [Circle test USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses) on [Base Sepolia](https://docs.base.org/get-started/connect-to-base) (84532). One HTTP 402 challenge led to one signed 0.01 USDC authorization and a 200 response. The buyer verified a CPU-generated proof locally and submitted it to the existing hook for agent 1. The testnet flow uses upfront settlement and sends no reputation transaction.

| Operation | Time (UTC) | Block | Receipt Gas |
| --- | --- | ---: | ---: |
| [USDC settlement](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) | 11:39:14 | 77,248,429 | 102,840 |
| [Buyer proof verification](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) | 11:39:17 | 77,248,444 | 636,478 |

**Read-only check.** After installing the JS dependencies, run `pnpm run pay:sepolia --verify`. This checks the [recorded payment](contracts/deployments/base-sepolia-payment.json) using the official RPC. It needs Python 3 to launch the command, no wallet and no local model. It checks the token domain, authorization nonce, transfer, block-level balance changes (−10,000 / +10,000), 12 public inputs, request binding, registry events, finality and `valid=true`. The verifier segment used 480,270 Gas within the second receipt. The local [inspector](#run-the-payment-inspector) shows both links and the downloadable receipt.

**Optional test purchase.** Use the published deployment and the matching [Phase 2 artifacts](#verify-phase-2). The command pins the chain, USDC contract, hook, agent, provider, facilitator and exact price. It refuses a different deployment. The provider had zero reviews, so this demo alone permits the explicitly pinned, registered first recipient when both count and score are zero. The ordinary client's reputation policy is unchanged.

1. `pnpm run pay:sepolia --init-buyer` prints the test buyer address. It uses `BASE_SEPOLIA_CLIENT_PRIVATE_KEY` if configured, otherwise creates or reuses a private, plaintext `.veripay/sepolia-buyer.key` (0600). Use a separate test-only wallet. Never put real assets in it or share the key.
2. Fund that address on Base Sepolia with [test USDC](https://faucet.circle.com/) and [test ETH](https://docs.base.org/get-started/get-funds) for the buyer's verification Gas. The facilitator submits the USDC transfer.
3. `pnpm run pay:sepolia --check` starts a temporary local prover and gateway, obtains an unsigned quote and simulates a real proof with `eth_call`. This is the default mode. Check the printed buyer, recipient and funding status.
4. **Only `pnpm run pay:sepolia --buy` authorizes a purchase.** It spends 0.01 test USDC plus verification Gas and publishes synthetic model inputs on-chain. It saves the request ID before signing. A recorded intent prevents a second authorization by that buyer in this workspace. Keep the journal and SQLite ledger together.
5. `pnpm run pay:sepolia --recover` rechecks the saved transaction pair or looks for an unconfirmed payment. It sends no transaction. An interrupted paid request can still lack a result. Recovery cannot recreate delivery or refund the buyer. New verified receipts stay in `.veripay/` and never replace the published file.

[Chinese walkthrough](learning/phase-16-guide.md) · [Technical report](docs/TECHNICAL_REPORT.md#phase-16-public-payment)

### Original verifier deployment

On 2026-12-13 at 16:01:58 UTC, the initial proof demonstration registered `valid=true` for agent 1 using a synthetic calibration sample. Phase 16 reused its contracts.

| Transaction | Block | Receipt Gas |
| --- | ---: | ---: |
| [Halo2 verifier deployment](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) | 71,279,195 | 2,959,031 |
| [ZkValidationHook proof verification](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) | 71,279,248 | 636,478 |

Run `pnpm run verify:sepolia` after installing JS dependencies to check the [public manifest](contracts/deployments/base-sepolia.json). It reads the two receipts, transaction input, validation events and registry state from the official RPC. The verifier call used 480,270 Gas within the second transaction. No wallet, model download or signing is required. [中文交接文档](docs/HANDOFF.md) · [Phase 7 walkthrough](learning/phase-7-guide.md)

Install the pinned Chromium headless shell once for the browser suite. The full audit builds the production UI, runs real browser purchases, exercises the deployment workflow on a disposable Anvil, and repeats the Phase 5 experiments in a separate directory.

```sh
pnpm --filter @veripay/dashboard exec playwright install chromium --only-shell
pnpm --filter @veripay/dashboard build
pnpm run dashboard:e2e
bash scripts/audit_honesty.sh
```

**Optional: deploy again with your own dedicated test wallet.** Run these from the repository root. A successful new deployment replaces the local manifest; use the read-only command above to check the published result instead.

- `pnpm run deploy:sepolia --rehearse` runs a disposable Anvil deployment, proof check and retry.
- `pnpm run deploy:sepolia --init-wallet` creates an ignored, owner-only `.env` with a fresh test key and the official RPC. It prints only the public address and refuses to replace an existing configuration. Alternatively, set `BASE_SEPOLIA_RPC_URL` and `BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY` yourself.
- Fund the address with [Base Sepolia test ETH](https://docs.base.org/get-started/get-funds#testnet-base-sepolia), then run `pnpm run deploy:sepolia --check` to read the network, address and balance without signing. No USDC is needed for proof verification.

**The deployment command `pnpm run deploy:sepolia` broadcasts new deployment transactions.** It checks chain 84532 and compares the block hash at the official RPC's finalized height, waits for confirmations on the official RPC, then reads back the verdict and digest. Only then does it write `contracts/deployments/base-sepolia.json` and print two Basescan links. Retries use the same signer and saved signed transactions in the ignored broadcast directory. [Base network details](https://docs.base.org/get-started/connect-to-base)

## Prerequisites

- Node.js 22.13 or newer (built-in SQLite) and pnpm 9 or newer.
- uv and CPython 3.11. Run `uv python install 3.11` if that interpreter is missing.
- Foundry with `forge`, `anvil`, and `cast` on `PATH`.

If Foundry is missing on Linux or WSL x86-64, run this from the repository root. The binaries stay in the ignored `.tools/` directory. Other platforms can use the [Foundry installer](https://www.getfoundry.sh/introduction/installation).

```sh
mkdir -p .tools/foundry
curl -fsSL https://github.com/foundry-rs/foundry/releases/download/v1.10.1/foundry_v1.10.1_linux_amd64.tar.gz -o .tools/foundry/foundry.tar.gz
printf '%s  %s\n' \
  '577ba5548f74748c7e75bd324a98084b8812b1a34001b5c9527c832975ad06bc' \
  '.tools/foundry/foundry.tar.gz' | sha256sum --check && \
  tar -xzf .tools/foundry/foundry.tar.gz -C .tools/foundry
export PATH="$PWD/.tools/foundry:$PATH"
```

## Verify Phase 0

```sh
pnpm install --frozen-lockfile
(cd zkml-service && uv sync --locked)

pnpm -r --if-present run typecheck
(cd zkml-service && uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)")
(cd contracts && forge --version && anvil --version)
```

Run `bash scripts/audit_honesty.sh` from the repository root before each phase commit, with the intended files staged. It checks production sources and the Git index, runs the available suites, and rejects empty or skipped test reports. It finds the repo-local Foundry binaries automatically. The [phase record](PROGRESS.md) contains the measurements and the [Phase 0 guide](learning/phase-0-guide.md) includes two hands-on checks.

These checks run without a `.env` file. The two example private keys in `.env.example` are publicly known Anvil defaults for local use only.

## Verify Phase 1

```sh
pnpm install --frozen-lockfile
pnpm --filter @veripay/guardrail test
pnpm run bench:ledger
pnpm -r --if-present run typecheck
```

- `@veripay/shared` validates risk requests and responses, policy configuration, and the fields of an x402 v2 quote needed by the payment policy. Shape validation does not verify a zk proof.
- `PolicyEngine.evaluate(quote, { requestId, nonce })` takes a stable, client-generated UUID and an optional authorization nonce. Reuse the request ID on retries. The engine validates the quote and reserves allowed amounts in integer micro-USDC before returning approval. It only approves the returned quote, not unvalidated fields from the server. Required reputation checks use an injected registry lookup and deny on failure.
- `pnpm run bench:ledger` measures only in-memory reservations, not SQLite or payment latency, at 1,000, 5,000 and 10,000 requests. Each batch uses a fresh ledger. Both windows retain all entries, and the script reports five timings and their median. Each window keeps a running total and advances past expired entries, making reservation work amortized O(1).
- `PolicyEngine` defaults to an in-memory `SpendLedger`. The client agent injects a persistent `SqliteLedger` for same-host coordination. Approvals count against both windows even if no payment settles. See [payment recovery](#payment-recovery).
- `PromptFirewall.inspect(text)` checks one untrusted field at a time. Its text rules inspect one layer of contiguous Base64 candidates, including Unicode formatting characters in decoded UTF-8 text. A flagged field is replaced with an empty string. A field that passes is still untrusted data and cannot grant payment authority.

The [Phase 1 guide](learning/phase-1-guide.md) traces a payment decision and includes experiments with the spending cap and text quarantine.

## Verify Phase 2

EZKL needs native `solc` to export its verifier. On Linux or WSL x86-64, install the pinned compiler from the repository root. Other platforms can put the equivalent native Solidity 0.8.28 binary on `PATH`.

```sh
mkdir -p .tools/solc
curl -fL 'https://raw.githubusercontent.com/ethereum/solc-bin/gh-pages/linux-amd64/solc-linux-amd64-v0.8.28+commit.7893614a' -o .tools/solc/solc
printf '%s  %s\n' '9a0fb7e0db2c0641dbae1c5cc645dc686820c83af516226abb1c0a2f76636f25' '.tools/solc/solc' | sha256sum --check && chmod +x .tools/solc/solc
.tools/solc/solc --version

cd zkml-service
uv sync --locked
uv run python src/train_and_export.py
uv run python src/setup_ezkl.py
uv run pytest -v
uv run uvicorn --app-dir src app:app --host 127.0.0.1 --port 8000
```

Training holds out 20% of the seeded synthetic wallet data for accuracy and ROC AUC. See `artifacts/training.json` for the split and metrics. The first setup fetches the public KZG ceremony parameters for the calibrated circuit from `kzg.ezkl.xyz`. Later runs reuse the hash-checked local SRS. Each setup builds fresh keys and verifies a genuine proof before publishing the complete generation. Run these commands in `zkml-service/` to locate the files for the exported verifier.

```sh
digest=$(sha256sum ../contracts/src/Halo2Verifier.sol | cut -d' ' -f1)
ls "artifacts/by-verifier/$digest"
cat "artifacts/by-verifier/$digest/manifest.json"
```

`contracts/src/Halo2Verifier.sol` is the generated, tracked source. Its SHA-256 with an `0x` prefix identifies the fixed-weight verifier in API responses. The same generation holds the ONNX graph, settings, keys, sample proof, and official EZKL calldata as raw bytes (`calldata.bin`) and hex (`calldata.hex`).

Send 12 numbers in `[0,1]`, in this order. The synthetic features represent wallet age over five years, collateral ratio relative to 3×, liquidation count out of ten, borrow utilization, collateral volatility, largest position share, stablecoin share, repayment rate, debt growth, liquid reserve share, protocol count out of ten, and active days out of 90. The exported ONNX also records the [feature names and order](zkml-service/src/model.py#L8).

With the service running, use Python 3 in a second terminal to check a valid response and a tampered one.

```sh
python3 - <<'PY'
import json
from urllib.request import Request, urlopen

base = "http://127.0.0.1:8000"
def post(path, body):
    req = Request(base + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urlopen(req) as res:
        return json.load(res)

print(json.load(urlopen(base + "/health")))
features = [0.42, 0.85, 0.12, 0.0, 0.67, 0.31, 0.90, 0.15, 0.05, 0.44, 0.23, 0.78]
for tamper in (False, True):
    result = post("/infer-and-prove", {"features": features, "tamper_proof": tamper})
    print(result["prediction"], post("/verify", {"features": features, **result}))
PY
```

Both modes generate a fresh proof. The test flag changes one proof byte before exporting calldata. Verification checks the pinned verifier, native proof, requested inputs at circuit precision, prediction derived from the two public logits, and exact calldata. The 12 quantized inputs and both outputs are public. `provingTimeMs` measures the local prover call. The [Phase 2 guide](learning/phase-2-guide.md) walks through the proof and two experiments.

## Verify Phase 3

Generate the Phase 2 artifacts first. From the repository root, install the Solidity dependencies once in a clean checkout and run the real verifier tests. The local `FOUNDRY_SOLC` setting is only needed when using the compiler installed above instead of Foundry's compiler cache.

```sh
export PATH="$PWD/.tools/foundry:$PATH"
if [ -x "$PWD/.tools/solc/solc" ]; then export FOUNDRY_SOLC="$PWD/.tools/solc/solc"; fi
(cd contracts && forge install OpenZeppelin/openzeppelin-contracts@tag=v5.4.0 foundry-rs/forge-std@tag=v1.9.7 --no-git --shallow)
(cd contracts && forge test -vv --gas-report)
bash scripts/audit_honesty.sh
```

The tests load `calldata.hex` from the current verifier's Phase 2 generation. They accept the original packet, reject a one-byte change in the proof, and reject the original proof when one public input changes. The `Halo2 staticcall gas` lines measure individual verification calls. Forge's per-function table aggregates successful and rejected calls. An Anvil receipt measures the complete transaction.

To deploy, start `anvil --host 127.0.0.1 --chain-id 31337 --silent` in one terminal. Use the same Foundry and solc settings in a second terminal.

```sh
rpc=http://127.0.0.1:8545
sender=$(cast rpc --rpc-url "$rpc" eth_accounts | python3 -c 'import json, sys; print(json.load(sys.stdin)[0])')
(cd contracts && forge script script/DeployLocal.s.sol:DeployLocal --rpc-url "$rpc" --chain 31337 --sender "$sender" --unlocked --broadcast)
cat contracts/deployments/local.json
```

Use the manifest after a successful broadcast. It identifies the six contracts and the example provider registered to the deployer. It is local state and must be regenerated when the Anvil chain is reset. `MockUSDC` implements the EOA `transferWithAuthorization` path with six decimals and the EIP-712 domain `MockUSDC` / `2`.

The registries use the project's ERC-8004-inspired interfaces. A new payee confirms a proposed wallet on-chain, and ERC-721 ownership transfer clears both active and pending wallet bindings. Local feedback requires an unused [payment reference](#payment-backed-reviews-phase-15) issued by the configured token.

Each validation writes one immutable record keyed by agent, validator and request hash. The registry emits `ValidationRecorded` with the verdict and verification Gas, then `ValidationEvidence` with the indexed validator and the calldata digest. This lets a log reader locate the individual record even when several validators check the same request. The verdict covers the proof and its public instances. The client must also match the inputs, prediction and payment to its HTTP request. [Phase 3 guide](learning/phase-3-guide.md)

## Verify Phase 4

After installing the workspace dependencies, Foundry, native solc and the Solidity libraries above, run this from the repo root.

```sh
pnpm run demo:local
bash scripts/audit_honesty.sh
```

The demo starts a fresh loopback Anvil and FastAPI, deploys in a temporary directory, and serves the facilitator and gateway on separate loopback ports. It trains the model if needed and builds missing EZKL artifacts. The first build needs the public ceremony SRS. Each JSON scenario row reports observed HTTP statuses and the number of wallet signatures. Paid rows also report both balance changes, receipt hashes, verification Gas and the registry score.

| Scenario | Expected observation |
| --- | --- |
| Normal request | 402 → 200, one signature, 10,000 atomic units transferred, native and on-chain verification succeed, score 100 |
| Overcharge | A 100,000-unit quote exceeds the 50,000-unit single-request cap, zero signatures and zero balance change |
| Changed proof byte | Payment settles, both verifiers reject, score 0 and the client persists a denylist entry |
| Flagged advisory text | Payment settles, both verifiers accept the proof, the firewall quarantines the response, score 0 |

The gateway uses the x402 v2 `upfront` flow. It verifies the authorization through the facilitator, settles it, and then requests inference. A paid response failure can therefore leave the transfer mined. A third wallet makes an independent verified purchase. The two negative cases each reopen their buyer and confirm that the denylist prevents a second signature. When the average falls to 50, the independent buyer is blocked by its 60-point reputation threshold. On a new local deployment, the client permits its explicitly configured registered recipient to receive its first review. The client shares spending windows and replay records across processes using the same ledger directory, network, asset and payer. The local denylist survives restarts.

If a request fails, check the inspector before paying again. In the upfront flow a gateway 502 can follow a successful transfer. The client checks the x402 receipt against the token's `Transfer` and `AuthorizationUsed` logs, including the signed nonce.

| Inspector | What the client knows | Next step |
| --- | --- | --- |
| Paid · incomplete (`SETTLED_INCOMPLETE`) | A transfer is confirmed. Inference, verification or feedback did not finish. | Inspect the transaction hash, amount and Gas. A new purchase can charge again. |
| Incomplete (`REQUEST_INCOMPLETE`) | The client could not confirm payment. A hash in the response body alone is insufficient. | Expand the receipt and select **Check payment**. This never signs a new authorization. |

The CLI prints the request ID to stderr before purchase. It reports confirmed incomplete charges on stderr and exits 1. A service outage alone does not trigger negative feedback or a denylist entry. Run `pnpm run dashboard:e2e` after the dashboard build to exercise both outages and a missing receipt on Anvil.

For a persistent local development chain, follow Phase 3 to deploy and start the Phase 2 FastAPI service. With Anvil defaults, account 0 owns the token, account 1 buys, and account 2 relays. From the repo root, mint 0.10 MockUSDC for the buyer on that local chain.

```sh
rpc=http://127.0.0.1:8545
owner=$(cast rpc --rpc-url "$rpc" eth_accounts | python3 -c 'import json,sys; print(json.load(sys.stdin)[0])')
buyer=$(cast rpc --rpc-url "$rpc" eth_accounts | python3 -c 'import json,sys; print(json.load(sys.stdin)[1])')
token=$(python3 -c 'import json; print(json.load(open("contracts/deployments/local.json"))["mockUSDC"])')
cast send --rpc-url "$rpc" --unlocked --from "$owner" "$token" 'mint(address,uint256)' "$buyer" 100000
```

Run each command in its own terminal.

```sh
pnpm --filter @veripay/local-facilitator start
pnpm --filter @veripay/server-gateway start
pnpm --filter @veripay/client-agent start
```

The CLI accepts an optional JSON risk request and an optional local `--scenario=overcharge|fake_proof|prompt_injection` argument. A blocked or rejected request exits 2. Set `LOCAL_FAULTS=1` when starting the local gateway to enable the `attack` query parameter or `x-veripay-fault` header. The demo creates its own short-lived state. For configuration and a packet-by-packet walkthrough, see the [environment example](.env.example) and [Phase 4 guide](learning/phase-4-guide.md).

## Payment recovery

Use the persistent Phase 4 local stack above, not the disposable demo. Save a UUID **before** starting a purchase. A fresh ID authorizes a new purchase; a retry must reuse the original ID.

```sh
id=$(node -p 'crypto.randomUUID()')
pnpm --filter @veripay/client-agent start --request-id "$id"
pnpm --filter @veripay/client-agent start --history
pnpm --filter @veripay/client-agent start --recover "$id"
```

- Retrying a recorded ID returns `REQUEST_REPLAY` (exit 2) with its ledger record, not a new result. The CLI attempts reconciliation if the payment is unconfirmed. Do not use an old ID for a different order.
- `--recover` never signs, pays, rates or requests another inference. It searches up to 2,000 blocks from the signing checkpoint for the payer and nonce. If needed, append `--tx 0x...` with the original transaction hash. The receipt must match the token, payer, payee, amount and nonce. A recovered transfer is not a refund or proof of delivery.
- `--history` lists the latest 100 reservations for the configured wallet. `RESERVED` and `UNCONFIRMED` do not establish payment. Only `SETTLED_INCOMPLETE`, `ACCEPTED` and `REJECTED` have a confirmed charge. No signing keys, signed authorizations, model inputs or predictions are stored in the ledger.
- The default directory is `.veripay/ledger`. All processes for a wallet must use the same local filesystem and absolute `VERIPAY_LEDGER_DIR` override, if set. Back it up privately. Changing or deleting it loses local replay protection. Reservations lapse from the one-hour and 24-hour budgets but IDs and nonces are retained. Database errors stop the purchase rather than falling back to memory. Use a fresh directory for an unrelated Anvil chain reset.
- The demo and dashboard launcher use disposable ledgers. Each benchmark case has isolated storage. The inspector accepts a UUIDv4 `X-Request-Id` on scenario POSTs; identical retries in its 100-row session return the original decision. [中文实验指南](learning/phase-8-guide.md)

## Reproduce the Phase 5 CPU benchmarks

The published baseline is the local Ryzen 9 7945HX run. Acceptance checks repeatability on that machine, not byte-for-byte agreement across CPU architectures. Use the locked Python environment, native solc and the local Phase 4 dependencies. The optional `pnpm run bench:zkml --check-models` preflight retrains all three networks in a temporary directory and checks each ONNX SHA-256 against the published CSV without proving or starting a chain.

The first full sweep downloads the public SRS for each newly selected circuit size. Keep new runs separate from the published evidence. Run the two workloads sequentially for comparable latency measurements.

```sh
(
  set -eu
  unset ENABLE_ICICLE_GPU ICICLE_BACKEND_INSTALL_DIR BENCH_DEVICE BENCH_SECURITY_FILENAME
  export VERIPAY_PROVER_DEVICE=cpu RAYON_NUM_THREADS=4
  mkdir -p .cache
  BENCH_RESULTS_DIR=$(mktemp -d "$PWD/.cache/benchmark.XXXXXX")
  export BENCH_RESULTS_DIR
  echo "$BENCH_RESULTS_DIR"
  pnpm run bench:zkml
  pnpm run bench:security
  pnpm run bench:plots
  uv run --project zkml-service --locked python benchmarks/check_results.py --compare "$BENCH_RESULTS_DIR"
)
```

The final command checks the independent run against the checked-in baseline. It requires matching model, circuit and verifier fingerprints even when accuracy and client verdicts agree. On other hardware, keep separate outputs and compare two runs on that host with `uv run --project zkml-service --locked python benchmarks/check_results.py DIR_A --compare DIR_B`. [Reproduction notes](learning/phase-5-guide.md)

The CSV contains one row per proof. Each row identifies the ONNX, calibrated settings, VK, SRS and generated Solidity by SHA-256. The settings digest omits the timestamp and sorts JSON object keys. Setup orders all calibrated range intervals before allocating tables. Each pair of calibration targets uses the same trained ONNX graph, candidate scales 6, 8 and 10, and 1,639 held-out wallets. Accuracy and ROC AUC use actual circuit witness outputs. Each of three selected wallets per configuration gets a fresh prover process, native verification, an Anvil verification transaction, and a changed-public-input check. Peak RSS is the Linux prover process high-water mark in decimal MB. Gas is reported separately for the estimate and the mined receipt.

The security JSON contains both client observations for each labeled case, including the signing decision, token balances, timings and transaction evidence. The x402 baseline retains the SDK's network selection and explicitly allows the local MockUSDC token. The bounds for the rolling-budget cases use a 0.05 USDC hourly allowance and a real prior purchase. Replay cases repeat a business request ID after a successful purchase. Each client starts from the same funded Anvil snapshot and client order alternates. The median and 95th percentile overheads use paired end-to-end differences. A negative difference is possible when a client refuses before paying or when proving times fluctuate.

The three figures and raw measurements are in [benchmarks/results](benchmarks/results). The honesty audit reruns both workloads and all plots in a separate directory, then reconciles the resulting configurations, metrics and verdicts. Set `BENCH_RESULTS_DIR` to an absolute directory to retain that independent run. Timings, randomized proofs, transaction hashes and transaction calldata Gas can vary. The Chinese guide includes interpretation, two data-integrity exercises and the pending GPU comparison. [Phase 5 guide](learning/phase-5-guide.md)
