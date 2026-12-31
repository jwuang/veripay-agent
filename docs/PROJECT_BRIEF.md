# VeriPay-Agent

## Who pays when a proof fails?

An AI agent buys a credit risk prediction for a synthetic wallet. The provider returns an invalid proof. The buyer detects the error, but the transfer has already settled. VeriPay-Agent investigates how payment timing changes the buyer’s loss.

## Design

The TypeScript client checks the quote, recipient and spending limits before signing an x402 payment. A Python service uses EZKL to prove a fixed-point neural network inference. The client matches the public inputs to the request and checks the proof locally and through a Solidity verifier. A second path on Anvil holds the buyer’s tokens in escrow until a matching proof succeeds.

## Findings

Across 30 failed deliveries tested under both payment methods, upfront buyers lost 0.30 MockUSDC. Escrow returned all principal once refunds completed. For 10 successful pairs, median total Gas was 17.9% higher with escrow. In a separate 500-purchase test, throughput plateaued near 0.67 orders per second. Raising concurrency from four to sixteen buyers increased p95 latency from 6.30 to 32.00 seconds.

## Limits

A valid proof establishes computation for the specified model and inputs. It cannot establish model quality or the safety of a provider’s message. The bilingual filter caught 6 of 12 adverse review messages. Quantized features and outputs are public.

## Public evidence

Two project-controlled wallets completed one 0.01 test USDC purchase on Base Sepolia. Anyone can check the [transfer](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) and [proof verification](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) with `pnpm run pay:sepolia --verify`. The gateway and prover ran locally.

[Video](media/veripay-demo.mp4) · [Technical report](TECHNICAL_REPORT.pdf) · [Source and measurements](https://github.com/jwuang/veripay-agent)
