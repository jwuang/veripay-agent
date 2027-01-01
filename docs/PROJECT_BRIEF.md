# VeriPay-Agent

## Who pays when a proof fails?

A buyer pays 0.01 MockUSDC for a credit risk prediction. Change one byte in the proof and both verifiers reject it. The payment still stands. What if the contract waited for a valid proof before releasing the funds?

## Two ways to buy one prediction

VeriPay-Agent connects a TypeScript buyer, a Python inference service and a Solidity escrow contract. The buyer checks the price and recipient before signing an x402 payment. It then checks the EZKL proof locally and on-chain, matching the public inputs to the request. In a separate ERC-20 flow, the buyer locks the price in escrow. The contract pays the provider only when the proof and inputs match.

## What the buyer lost

Of 40 matched pairs on Anvil, 30 failed because of a changed proof, different inputs or a missed deadline. Upfront buyers lost 0.30 MockUSDC. Escrow returned all principal, including ten refunds triggered after expiry.

Across ten successful pairs, median total gas was 933,233 upfront and 967,510 in escrow (+3.7%). The original comparison found a 17.9% gap. The local token now records payment references for reviews, increasing upfront costs. Each path includes different transactions, and gas remains an expense even after a refund.

## Where the evidence stops

The model uses synthetic wallets. A proof verifies computation for public, quantized inputs and outputs. Prediction quality needs separate evaluation. The Chinese and English text filter caught only 6 of 12 adverse review messages.

## Public evidence

Two project-controlled wallets completed one 0.01 test USDC upfront purchase on Base Sepolia. Inspect the [transfer](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) and [proof verification](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) in the block explorer. The gateway and prover ran locally. Run `pnpm run pay:sepolia --verify` for a read-only check.

[Video](media/veripay-demo.mp4) · [Technical report](TECHNICAL_REPORT.pdf) · [Paired orders](../benchmarks/results-settlement/economics.json) · [Source](https://github.com/jwuang/veripay-agent)
