# VeriPay-Agent

[中文](README.zh-CN.md) · [Watch the demo · 2:08](https://github.com/jwuang/veripay-agent/raw/refs/heads/main/docs/media/veripay-demo.mp4) · [One-page brief](docs/PROJECT_BRIEF.pdf) · [Technical report](docs/TECHNICAL_REPORT.pdf) · [Developer guide](docs/DEVELOPER_GUIDE.md)

**Who pays when a proof fails?** A buyer pays 0.01 MockUSDC for a credit risk prediction. Change one byte of the proof and both verifiers reject it. The transfer still stands. With escrow, the same failure returns the buyer’s principal.

VeriPay-Agent is a working prototype for buying verifiable machine learning predictions. It pairs a TypeScript buyer with an EZKL prover and Solidity contracts. The payment inspector lets you follow a quote from the first HTTP 402 response to the final token balance.

[![The inspector shows an overcharge blocked before signing, an invalid proof rejected after settlement and a successful purchase.](docs/media/inspector.png)](https://github.com/jwuang/veripay-agent/raw/refs/heads/main/docs/media/veripay-demo.mp4)

**Follow the recording** · 00:49 altered proof · 01:21 refund · 01:29 paired results · 01:47 public receipts<br>
[Six recorded outcomes](docs/media/recorded-session.json) · [Mobile view](docs/media/inspector-mobile.png) · [English captions](docs/media/veripay-demo.en.srt) · [中文字幕](docs/media/veripay-demo.zh.srt)

## What did escrow change?

In 40 matched pairs on Anvil, both orders in each pair started from the same snapshot with identical inputs and prices. Ten pairs succeeded. Thirty pairs failed, split evenly between an altered proof, a proof for different inputs and no delivery.

| Buyer outcome on Anvil | Upfront x402 | ERC-20 escrow |
| --- | ---: | ---: |
| Failed orders with a net charge | 30 / 30 | 0 / 30 |
| Principal lost across failures | 0.30 MockUSDC | 0.00 MockUSDC |
| Median total gas per successful order | 933,233 | 967,510 |

Escrow used **3.7% more gas** on successful orders. The [earlier comparison](benchmarks/results-phase10/economics.json) found a 17.9% gap. The local token now records payment references for reviews, raising upfront costs. The two paths perform different operations. The gas figures cover all parties’ transactions and exclude setup. Refunds cover only the token principal. Expired deposits require a refund transaction.

[40 pairs](benchmarks/results-settlement/economics.json) · [Results by scenario](benchmarks/results-settlement/settlement.png) · [Failure cost model](benchmarks/results-settlement/failure_cost.png) · [Methods and limitations](docs/TECHNICAL_REPORT.md#controlled-experiments)

## How it works

```mermaid
flowchart LR
  A["Buyer checks price and recipient"] --> B["x402 payment"]
  A --> C["Lock tokens in escrow"]
  B --> D["Check proof and inputs"]
  C --> E["Contract checks proof and inputs"]
  D --> F["Accept or reject · payment stands"]
  E --> G["Pay provider or refund buyer"]
```

- **Buyer** · [Deterministic policy](packages/guardrail/src/policyEngine.ts) checks spending limits before signing. In the [80-case comparison](benchmarks/results/security_bench.json), 30 adverse requests stopped before payment and 30 were rejected after payment. All 20 benign requests passed.
- **Inference** · A [Python service](zkml-service/src/app.py) proves a fixed-point model on 12 synthetic wallet features. A valid proof can belong to a different request, so the [client](packages/client-agent/src/agent.ts) also compares the public inputs. Quantized features and outputs are public. Prediction quality needs separate evaluation.
- **Settlement** · The upfront path uses x402 v2 and EIP-3009. [RiskEscrow](contracts/src/RiskEscrow.sol) is a separate local ERC-20 contract. Its release condition covers the proof and committed inputs. Free text receives a separate check that caught only [6 of 12 adverse review messages](benchmarks/results-phase14.5/summary.json) in Chinese and English.

## Inspect a public purchase

Two project-controlled wallets completed one **0.01 test USDC** upfront purchase on Base Sepolia. The gateway and prover ran locally. The chain records the [transfer at block 77,248,429](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) and [proof verification at block 77,248,444](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec). The escrow comparison ran on Anvil.

The same network also records the [verifier deployment](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) and [initial proof check](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e).

With Node.js 22.13+, pnpm 9+, Python 3 and network access, check the [receipt manifest](contracts/deployments/base-sepolia-payment.json) without a wallet or signature.

```sh
pnpm install --frozen-lockfile
pnpm run pay:sepolia --verify
```

## Explore locally

- **Watch offline** · Open [docs/portfolio.html](docs/portfolio.html) in a browser from a local copy. Use a full checkout to keep videos, PDFs and data links together. Switch between four delivery scenarios to compare balances and gas. The video has synthetic English narration and bilingual captions.
- **Try the inspector** · Follow the [Linux / WSL2 setup](docs/DEVELOPER_GUIDE.md#run-the-payment-inspector), then run `pnpm run dashboard:local`. Open [localhost:4173](http://127.0.0.1:4173), try **Fake proof**, and compare it with the altered proof under **Escrow**.
- **Go deeper** · [Payment recovery](docs/DEVELOPER_GUIDE.md#payment-recovery) · [500 purchases on one CPU prover](benchmarks/results-phase14/fig_load.png) · [Technical report in Markdown](docs/TECHNICAL_REPORT.md)
