# VeriPay-Agent

## Abstract

An agent buying an inference must decide both whether to pay a quoted price and whether to trust the delivered result. VeriPay implements those decisions at different points in an HTTP 402 transaction. A deterministic client policy controls authorization. The client checks the requested inputs and prediction against the public instances and verifies the pinned circuit natively and on-chain. On a local EVM, the client detected all 60 labeled adverse cases and accepted all 20 benign cases. Half the adverse cases had already settled when the client rejected their responses. Across six CPU configurations, median proving time ranged from 411 to 1,864 ms while all 18 verification transactions used between 548,893 and 549,196 Gas. [Experimental records](../benchmarks/results)

## Motivation and threat model

A provider controls the quote, response text, prediction and proof packet. It can ask for an excessive payment, name an unexpected recipient, return an unrelated inference, or put instructions in an advisory field. A valid authorization gives the facilitator permission to transfer the specified amount. A valid proof establishes a statement about the circuit's public instances. Each assurance needs an application-level check against the intended request. The client trusts its configured chain, deployed registry and verifier addresses, its signer and the pinned native verifier. An authorized but poor-quality model remains possible. The credit-risk task uses labeled synthetic wallets. [Policy implementation](../packages/guardrail/src/policyEngine.ts) · [Model](../zkml-service/src/model.py)

## System architecture

The TypeScript client discovers the recipient through the project's ERC-8004 registry subset. It checks the unsigned x402 v2 quote, reserves integer micro-USDC against rolling budgets and signs the resulting EIP-3009 typed message. The gateway's facilitator settles that authorization before the FastAPI service returns a prediction, proof and official EZKL calldata. The client checks the payment receipt, verifies the result and writes feedback. The React inspector joins the gateway's HTTP completions to the client's decision by request ID. It reads registrations, current wallets and scores at one Anvil block so a later rating cannot change one field midway through the same view. [Architecture diagram](../README.md#run-the-payment-inspector) · [Inspector](../dashboard/server/inspector.ts)

## Implementation details

The three MLPs take 12 features and emit two logits. EZKL compiles their ONNX graphs into fixed-point circuits. Native verification checks the public inputs at circuit precision, claimed prediction and encoded calldata. The hook passes EZKL's bytes unchanged to the Solidity verifier and stores the result for the agent, validator and request hash. The client reads that record back at the receipt block. An HTTP success, a successful EVM transaction and a true proof verdict are observable separately. The firewall reports matched rule names while quarantining the untrusted field. [Native checks](../zkml-service/src/app.py) · [Hook](../contracts/src/ZkValidationHook.sol) · [Guarded client](../packages/client-agent/src/agent.ts)

### Payment recovery

Before signing, the client persists a reservation, the EIP-3009 nonce and the starting block. A SQLite write transaction serializes budget checks and reservations across processes. If the payment response is lost, the client looks up the authorization by payer and nonce and requires a matching transfer in the same successful token receipt. It never treats a recovered charge as verified delivery. In a local Anvil test, the client rejected a different transaction of the same amount and recovered the original receipt without signing or mining another transaction. The published latency tables are the Phase 6.5 reference, not timings for the new storage layer. [Recovery walkthrough](../learning/phase-8-guide.md)

## Experimental evaluation

On an AMD Ryzen 9 7945HX under WSL2, EZKL 23.0.5 evaluated all 1,639 held-out wallets for each model and calibration target. Each configuration produced three timed proofs in fresh processes with four Rayon threads. Every proof passed native and EVM verification, then the EVM rejected the same proof with one changed public input. Times and Gas are medians over those three proofs. The two entries in each cell use resources and accuracy calibration, respectively. [Trial-level CSV](../benchmarks/results/zkml_bench.csv) · [Proof-cost figure](../benchmarks/results/fig1_zkml_tradeoff.png)

| Model | Circuit accuracy (%) | Circuit ROC AUC | Proving (ms) | Receipt Gas |
| --- | ---: | ---: | ---: | ---: |
| Small | 89.38 / 89.32 | 0.95635 / 0.95648 | 411 / 741 | 548,953 / 549,054 |
| Medium | 87.61 / 88.10 | 0.95600 / 0.95628 | 626 / 1,245 | 548,994 / 549,083 |
| Large | 87.68 / 88.16 | 0.95485 / 0.95510 | 1,052 / 1,864 | 549,011 / 549,160 |

Accuracy calibration recovered eight additional correct classifications in both Medium and Large and lost one in Small. All configurations produced a 3,072-byte proof with 14 public instances. Large/accuracy took 4.53 times as long to prove as Small/resources, while their median receipts differed by only 207 Gas. Repeatability checks compare model, circuit and verifier fingerprints on the same host. [Local baseline](../PROGRESS.md#本机基准验收)

The client comparison started each pair from the same Anvil snapshot, alternated client order and verified token balance conservation. The baseline retained the x402 SDK's native network and asset checks. Detection includes refusal before signing and rejection after payment. [Paired JSON](../benchmarks/results/security_bench.json) · [Detection by category](../benchmarks/results/fig2_security_comparison.png)

| Client | TP / FN | FP / TN | Recall | Precision | F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| SDK baseline | 6 / 54 | 0 / 20 | 10% | 100% | 0.1818 |
| VeriPay | 60 / 0 | 0 / 20 | 100% | 100% | 1.0000 |

VeriPay prevented 30 signatures and rejected 30 paid responses. In seven integrity cases the EVM proof remained valid for a different claim. Request, model or prediction binding caught the mismatch. Across 20 benign pairs, guarded requests averaged 1,579 ms, including 1,173 ms for proving (74.3% of mean latency). Guarded minus baseline end-to-end time was +140.10 ms at p50 and +179.75 ms at p95. Each arm generated its own proof, so the paired difference includes prover variance. [Latency decomposition](../benchmarks/results/fig3_latency_breakdown.png)

### Proof-conditioned escrow on Anvil

The upfront client rejected a one-byte proof mutation **after** transferring 10,000 micro-USDC. In a separate local experiment, the buyer instead approved the exact price and funded an escrow before inference. The escrow checked 12 committed inputs, delegated verification to the pinned Halo2 hook and exposed only the proven output logits as the on-chain prediction. A valid proof paid the provider; a mutated proof, a proof for a different input and an expired order each returned the principal. After expiry a caller must trigger the refund.

| Scenario | Approval Gas | Funding Gas | Resolution Gas | Provider gain (micro-USDC) |
| --- | ---: | ---: | ---: | ---: |
| Valid | 46,341 | 227,340 | 693,809 | 10,000 |
| Mutated | 46,341 | 227,340 | 216,550 | 0 |
| Other inputs | 46,341 | 227,340 | 150,270 | 0 |
| Timeout | 46,341 | 227,328 | 49,368 | 0 |

These are [single observations on disposable Anvil](../benchmarks/results-escrow/anvil.jsonl), not a matched performance study. A successful order consumed 967,490 Gas across three transactions, excluding deployment and minting. The 480,270 Gas spent inside the verifier is already included. This local ERC-20 experiment is not an x402 settlement extension. It does not prove fresh execution on repeated inputs or guarantee confidential delivery. Proofs cannot adjudicate an untrusted advisory note.

### Public testnet verification

On Base Sepolia (chain 84532), the [Halo2 verifier deployment](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) consumed 2,959,031 Gas. A [separate proof transaction](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) at block 71,279,248 consumed 636,478 Gas, including 480,270 Gas inside the verification call. The registry recorded a valid proof for agent 1, the submitting validator and the Keccak-256 digest of the EZKL calldata. The deployed verifier runtime matched the local build. This test used one synthetic calibration sample. It demonstrates public verification, not a testnet USDC purchase or a measure of model accuracy. [Receipt manifest](../contracts/deployments/base-sepolia.json)

## Limitations and future work

The fixed corpus measures coverage of these cases. Three timed proofs per configuration and 20 benign request pairs provide limited information about tail latency. Upfront settlement leaves the buyer charged for a subsequently rejected response. Processes on one host can share the SQLite ledger; independent hosts cannot coordinate budgets this way. The inspector retains 100 session decisions, and public inputs reveal quantized features and outputs. GPU work will hold model, keys, SRS and samples fixed, instrument CUDA kernel execution and measure same-host CPU and GPU latency and memory. [GPU experiment plan](../PROGRESS.md#phase-5-定量实验) · [Testnet procedure](../README.md#verification-and-base-sepolia)
