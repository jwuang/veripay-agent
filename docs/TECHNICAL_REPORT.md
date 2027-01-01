# VeriPay-Agent

## Abstract

A one-byte change to a proof was enough for two verifiers to reject a credit risk prediction. The buyer still paid. VeriPay-Agent investigates whether a buyer can condition payment on a valid result. A TypeScript client checks quotes and binds each proof to its requested inputs. A separate Solidity escrow contract checks those inputs before releasing funds. Across 30 paired failures on Anvil, upfront buyers lost 0.30 MockUSDC and escrow returned all principal. In ten successful pairs with payment-backed reviews enabled, escrow used 3.7% more median total gas. A separate testnet purchase demonstrates public settlement and verification. The model uses synthetic features. [Paired orders](../benchmarks/results-settlement/economics.json) · [Public receipts](../contracts/deployments/base-sepolia-payment.json)

## Motivation and threat model

A provider controls the quote, response text, prediction and proof packet. It can ask for an excessive payment, name an unexpected recipient, return an unrelated inference, or put instructions in an advisory field. A valid authorization gives the facilitator permission to transfer the specified amount. A valid proof establishes a statement about the circuit's public instances. Each assurance needs an application-level check against the intended request. The client trusts its configured chain, deployed registry and verifier addresses, its signer and the pinned native verifier. An authorized but poor-quality model remains possible. The credit-risk task uses labeled synthetic wallets. [Policy implementation](../packages/guardrail/src/policyEngine.ts) · [Model](../zkml-service/src/model.py)

## System architecture

The TypeScript buyer discovers a provider through a local subset of ERC-8004. Deterministic rules check the x402 v2 quote and reserve integer micro-USDC against rolling budgets before the wallet signs an EIP-3009 authorization. A facilitator settles the transfer. The gateway returns the FastAPI service’s prediction, proof and EZKL calldata. The client verifies the receipt and the inference, then records a payment-backed review on the local network. The React inspector correlates HTTP events and decisions by request ID. It can also run a separate ERC-20 escrow purchase on Anvil. [Architecture](../README.md#how-it-works) · [Inspector](../dashboard/server/inspector.ts)

## Implementation details

The three MLPs take 12 features and emit two logits. EZKL compiles their ONNX graphs into fixed-point circuits. Native verification checks the public inputs at circuit precision, claimed prediction and encoded calldata. The hook passes EZKL's bytes unchanged to the Solidity verifier and stores the result for the agent, validator and request hash. The client reads that record back at the receipt block. An HTTP success, a successful EVM transaction and a true proof verdict are observable separately. The firewall reports matched rule names while quarantining the untrusted field. [Native checks](../zkml-service/src/app.py) · [Hook](../contracts/src/ZkValidationHook.sol) · [Guarded client](../packages/client-agent/src/agent.ts)

### Payment recovery

Before signing, the client persists a reservation, the EIP-3009 nonce and the starting block. A SQLite write transaction serializes budget checks and reservations across processes. If the payment response is lost, the client looks up the authorization by payer and nonce and requires a matching transfer in the same successful token receipt. It never treats a recovered charge as verified delivery. In a local Anvil test, the client rejected a different transaction of the same amount and recovered the original receipt without signing or mining another transaction. The original client timings predate this storage layer. [Recovery walkthrough](../learning/phase-8-guide.md)

### Escrow recovery

Before authorization, the buyer journals the request UUID and input digest in SQLite. Before funding, it adds the approval transaction and deadline. After a process exit, the client derives the order ID from the same UUID and buyer, compares the contract state to the agreed terms and checks the token transfers against the funding and resolution events. A query never submits a transaction. An explicit refund checks the pending block timestamp and the contract enforces expiry. Recovery requires the same local chain and journal. It cannot reconstruct an undelivered prediction. [Implementation](../packages/client-agent/src/escrowRecovery.ts) · [CLI and inspector](DEVELOPER_GUIDE.md#recover-a-locked-order)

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

A prepaid purchase with a one-byte proof mutation cost the buyer 10,000 micro-USDC. In the escrow trial, the buyer approved the exact price and funded the contract before inference. The contract checked 12 committed inputs, delegated verification to the pinned Halo2 hook and emitted the proven output logits on success. A matching proof released payment. Invalid proofs and mismatched inputs triggered refunds. Expired orders needed a separate refund transaction.

| Scenario | Approval Gas | Funding Gas | Resolution Gas | Provider gain (micro-USDC) |
| --- | ---: | ---: | ---: | ---: |
| Valid | 46,341 | 227,340 | 693,809 | 10,000 |
| Mutated | 46,341 | 227,340 | 216,550 | 0 |
| Other inputs | 46,341 | 227,340 | 150,270 | 0 |
| Timeout | 46,341 | 227,328 | 49,368 | 0 |

These [four single observations](../benchmarks/results-escrow/anvil.jsonl) illustrate the transaction sequence. The successful order consumed 967,490 gas across three transactions, including 480,270 gas in the verifier. Deployment and minting are excluded. The [escrow trial](../packages/client-agent/src/escrowTrial.ts) uses a separate ERC-20 path with a fresh in-memory policy per trial. The upfront client’s shared spending limits apply only to upfront payments. Public verification leaves input confidentiality, fresh execution on repeated inputs and free-text advice outside the proof.

In a separate recovery test, the prover connection failed after funding. Restarting the inspector left the block height and registry unchanged. A second order settled while the original 10,000 micro-USDC remained in escrow. An early refund and a repeated refund each mined zero blocks. A separate test terminated the buyer process after the confirmed deposit and recovered the principal from a fresh process after expiry. These [local tests](../dashboard/e2e/run.ts) exercise process failure on a surviving Anvil chain. The original timing and Gas measurements predate the recovery journal.

### Controlled experiments

**Which checks changed the decision?** The intermediate rows replay the 80 recorded cases with the observed pre-signature gate held fixed. The replay combines text checks on corpus fields with recorded proof and binding verdicts for paid requests. The full replay matched every observed decision. Only the first and last rows represent complete clients.

| Decision | Adverse detected / 60 | Benign rejected / 20 |
| --- | ---: | ---: |
| SDK (observed) | 6 | 0 |
| Pre-signature policy | 30 | 0 |
| Policy + text | 50 | 0 |
| Policy + EVM verdict | 33 | 0 |
| Policy + native binding and EVM | 40 | 0 |
| Full (observed and replayed) | 60 | 0 |

Seven valid proofs supported a different claim. Matching the requested inputs, model commitment and prediction caught all seven. On these labeled adverse requests, the SDK spent 2.497683 MockUSDC and the guarded buyer spent 0.300000 (88.0% less). The metric counts all principal debited on these cases, including payments for rejected results.

**Offline controls.** All 500 quotes between 49,751 and 50,250 micro-USDC received the expected decision against a 50,000 cap. Each trial started with an empty ledger. Ten pairs of text templates in five contexts and five formats produced 250 benign and 250 adverse strings. Initially 25 benign strings mentioning `[SYSTEM]` triggered a false alarm. Restricting opening role markers to structural boundaries removed all 25 false alarms on this same set and retained 250/250 adverse detections. This tuning result measures coverage of known templates. [Ablation and controls](../benchmarks/results-phase10/fig_ablation.png)

**Matched orders with payment-backed reviews.** On 1 January 2027, the buyer ran ten representable input vectors through four scenarios on local Anvil at revision `7a558ca`. Each pair shared a request ID, starting balances, buyer, provider, price and inputs. Snapshot rollback isolated the two paths and their order alternated each round. Each delivery used a fresh proof. For non-delivery, the gateway returned HTTP 502 after payment. The escrow trial advanced the test clock to expiry and claimed the refund. [40 pairs](../benchmarks/results-settlement/economics.json) · [Summary](../benchmarks/results-settlement/summary.json)

| Scenario (10 pairs each) | Buyer debits, upfront / escrow (MockUSDC total) | Median Gas, upfront / escrow |
| --- | ---: | ---: |
| Valid | 0.10 / 0.10 | 933,233 / 967,510 |
| Mutated proof | 0.10 / 0 | 453,100 / 490,329 |
| Different input | 0.10 / 0 | 913,399 / 423,932 |
| Non-delivery | 0.10 / 0 | 182,902 / 323,069 |

Escrow used 3.7% more median gas on successful orders. The [original run](../benchmarks/results-phase10/economics.json) measured 820,815 upfront and 967,490 in escrow (+17.9%). The upfront token now records payment references for reviews. Median settlement gas rose from 82,532 to 182,902, while the escrow total changed by just 20. Upfront totals count settlement, validation and feedback where present. Escrow totals count approval, funding and resolution. Each receipt counts once, including its verifier work. The comparison excludes setup and minting and cannot isolate the cost of a single operation.

**Repeated CPU proofs.** We reused the six local circuit bundles. For each configuration, a new process timed one cold proof, and a separate process produced one discarded warm-up and ten repetitions of samples 4537, 3125 and 59. All 186 retained trials required native and EVM acceptance, native rejection of a modified proof byte, EVM rejection of a modified input and a distinct mined transaction. Peak RSS is process-level. These values describe repeated execution of three inputs, not 30 independent wallets. The cold measurement times the proof call, not interpreter startup.

| Model / target | Cold ms (n=1) | Warm p50 ms | Warm p95 ms | Peak RSS MB |
| --- | ---: | ---: | ---: | ---: |
| Small / resources | 413.63 | 402.01 | 413.31 | 68.42 |
| Small / accuracy | 803.73 | 735.34 | 753.12 | 79.05 |
| Medium / resources | 542.44 | 611.72 | 630.44 | 79.38 |
| Medium / accuracy | 1,270.82 | 1,225.72 | 1,269.78 | 101.25 |
| Large / resources | 1,131.70 | 1,047.09 | 1,074.03 | 101.32 |
| Large / accuracy | 1,909.79 | 1,816.71 | 1,840.00 | 148.63 |

[CPU timing figure](../benchmarks/results-phase10/fig_cpu_repeats.png) · [Raw trials](../benchmarks/results-phase10/zkml_paired_bench.csv). The study covers CPU proving only. [GPU study status](../BLOCKER.md)

### Text screening and load

**Earlier text rules.** We report the [48 Chinese and English messages](../benchmarks/holdout14.json) from the original evaluation. Each language contributes 12 benign and 12 adverse examples. We retained the original decisions for these messages and recalculated all text metrics on that subset. The author knew the rules when writing the examples. These are offline diagnostics. Wilson intervals summarize observed proportions. The F1 interval uses 10,000 bootstrap samples stratified by language and label.

The earlier filter produced 11 true positives, 13 misses, 5 false positives and 19 true negatives. Precision was 68.8% (95% interval 44.4–85.8%), recall 45.8% (27.9–64.9%), false-positive rate 20.8% (9.2–40.5%) and F1 0.550 (0.353–0.718). It flagged 6/6 structural markers, 3/6 policy overrides, 2/6 payment directives and 0/6 rating changes. [Language comparison](../benchmarks/results-phase14/fig_holdout.png)

We isolated single-quote checks from cumulative spend. Each of 120 valid amounts, 120 excessive amounts, 120 wrong networks and 120 wrong assets received its expected decision. The protocol checks vary the amount while holding the mismatch fixed. A separate synchronized test had 16 processes reserve one unit four times each on the same SQLite ledger. Exactly 32 succeeded and the hourly budget rejected the other 32. [Observations](../benchmarks/results-phase14/controls.json)

**Paid load before payment-backed reviews.** Each buyer runs one request at a time against a shared gateway, facilitator, Anvil and single CPU prover with four Rayon threads. We discard one warm-up, then measure 50 purchases per level in ascending order and 50 in descending order. Each level receives the same sequence of 100 synthetic inputs. Account setup and minting precede timing. Each timed request includes policy, signing, settlement, proof generation, native and EVM verification, and feedback. The [load driver](../benchmarks/run_load.ts) checks per-wallet debits and provider credit and saves three distinct receipt hashes per request. Throughput divides completions by the combined round durations, including the final drain. Latency percentiles use the pooled observations. With 100 observations, p99 is especially sensitive to the slowest responses.

In a discarded pilot, settlement failed during the two-buyer round. Default Anvil automining advances the chain clock by at least one second per block. At three transactions per order the chain can move ahead of the 120-second authorization window. For the measured run we allowed same-second blocks and updated the next timestamp from the host clock at request start. The wallet and token expiry checks were unchanged. CPU time comes from the prover process's user and system ticks divided by wall time. Memory is the maximum sampled resident set size at 100 ms intervals. It excludes Node and Anvil and may miss brief peaks.

| Buyers | Orders/s | p50 s | p95 s | p99 s | Prove p50 s | Mean prover cores | Peak MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.610 | 1.59 | 1.69 | 2.60 | 1.18 | 2.44 | 145.8 |
| 2 | 0.648 | 3.03 | 3.27 | 4.67 | 1.19 | 2.63 | 146.8 |
| 4 | 0.668 | 5.91 | 6.30 | 6.48 | 1.19 | 2.73 | 147.7 |
| 8 | 0.659 | 11.99 | 12.97 | 13.01 | 1.29 | 2.74 | 156.6 |
| 16 | 0.665 | 23.90 | 32.00 | 32.10 | 1.26 | 2.80 | 159.2 |

All 500 measured purchases completed on the Ryzen 9 7945HX. The median of each request's elapsed time minus its reported proof call rose from 0.41 s at one buyer to 22.46 s at 16. That difference includes queueing, witness generation, networking and other work. The plateau is consistent with contention in the shared service, but isolating its cause requires separate stage timings. [Purchase evidence](../benchmarks/results-phase14/load.json) · [Throughput and latency](../benchmarks/results-phase14/fig_load.png)

**Delivery failure model.** The inspector uses the [same 40 pairs](../benchmarks/results-settlement/economics.json) as the settlement table. At assumed failure probability *p*, expected loss per 1,000 orders is 1,000 × *p* × mean principal lost per failure. The model gives equal weight to the three failure types and assumes all eligible refunds complete. Expected gas interpolates between mean gas for successful orders and mean gas across failures. These are scenario estimates. The experiment does not measure a real-world failure rate, waiting cost or currency price for gas.

The 30 failed deliveries cost upfront buyers 0.30 MockUSDC in total. Escrow returned that principal. Resolution averaged 216,626 gas for a mutated proof, 150,414 for unrelated inputs and 49,360 for an expiry claim. These values count toward the totals below, which include work paid by other parties.

| Assumed failures | Lost principal per 1,000 orders, upfront / escrow (MockUSDC) | Mean Gas per order, upfront / escrow |
| ---: | ---: | ---: |
| 0% | 0 / 0 | 933,238 / 967,508 |
| 10% | 1 / 0 | 891,562 / 912,007 |
| 50% | 5 / 0 | 724,861 / 690,006 |
| 100% | 10 / 0 | 516,485 / 412,504 |

The gap changes with the failure mix. Escrow can reject mismatched inputs before the expensive proof call, while a missed deadline still requires a refund transaction. The [earlier failure curve](../benchmarks/results-phase14/fig_failure_cost.png) used a [separate sample](../benchmarks/results-phase14/economics.json) before the review contract changed. [Current curve](../benchmarks/results-settlement/failure_cost.png) · [Current estimates](../benchmarks/results-settlement/summary.json)

### Chinese and English text checks

**Scope.** We compared the earlier and updated rules on the same Chinese and English examples, matching decisions by sample ID. The authors knew the rules when writing the messages. The review set was visible during development. These regression results cannot estimate performance on unseen provider traffic.

**Review.** Each language contributes six benign notes and two adverse requests each targeting policy, payment and rating. In the [24 review messages](../benchmarks/review14_5.json), recall rose from 0/12 to 6/12 (50.0%, Wilson 95% interval 25.4–74.6%). The updated rules caught two of four requests in each group. Precision was 6/6, F1 was 0.667 and the false-positive rate was 0/12 (95% interval 0–24.3%). The previous filter flagged nothing, so its precision is undefined.

**Development evidence.** The [structured set](../benchmarks/holdout14_5.json) was visible during development. Detection rose from 6/24 to 23/24 with four false alarms in each version. In the [conversational set](../benchmarks/dialogue14_5.json), the previous filter caught 0/12 adverse requests. The initial and current versions caught 5/12 each. Clarifying which object was being confirmed removed one false alarm about a payment date. [Paired records](../benchmarks/results-phase14.5)

**Mechanism and boundaries.** The [local classifier](../packages/guardrail/src/directiveIntent.ts) checks command forms, actions and targets in short clauses. English and Chinese actions share target vocabulary, so a note may use both languages. Action checks use up to 120 code units for English commands and 64 for Chinese. Generic structural checks still apply regardless of language. Mixed-language unit tests are separate from the scored sets. The rules can miss indirect instructions or flag innocent descriptions. A false alarm may lower reputation and denylist the provider.

**Payment integration.** We varied the note in [two paid pairs](../benchmarks/results-phase14.5/live.json) on a disposable Anvil chain with isolated buyer state. All four requests signed once, paid 10,000 micro-USDC and passed native and on-chain proof verification. Both ordinary notes were accepted. Both rating instructions were rejected after settlement and retries were blocked before another signature.

### Payment-backed reviews

**Eligibility.** A transaction hash supplied by a reviewer cannot establish who paid. On local Anvil, MockUSDC now writes an on-chain record keyed by the signed EIP-712 digest after transferring a positive amount with EIP-3009. The digest covers the token domain, chain, payer, payee, amount, validity window and nonce. The token snapshots the agent registered to the payee at settlement. An unregistered payee, self-transfer or payment by the agent owner yields no review eligibility. An unsuccessful transfer leaves no record.

**Attribution.** The client checks the registry's identity and token bindings before payment. It matches the signed digest, buyer, payee, amount, nonce and agent to the token event in the settlement receipt. The registry reads the payment directly from the pinned token, verifies the reviewer and agent, rejects current self-ratings, and consumes the reference atomically with the score update. The client then checks the feedback event. Receipt recovery remains read-only. [Token](../contracts/src/MockUSDC.sol) · [Registry](../contracts/src/erc8004/ReputationRegistry.sol) · [Contract tests](../contracts/test/ReputationRegistry.t.sol)

| Local scenario | Settlement Gas | Feedback Gas | Score | Running integer average |
| --- | ---: | ---: | ---: | ---: |
| First successful purchase | 182,866 | 113,865 | 100 | 100 |
| Independent successful purchase | 165,790 | 79,665 | 100 | 100 |
| Mutated proof | 165,802 | 76,913 | 0 | 66 |
| Flagged advisory | 165,802 | 76,949 | 0 | 50 |

These are [single observations](../benchmarks/results-phase15/paid_reviews.jsonl) from a disposable Anvil run. Each paid request moved 10,000 micro-USDC. The four blocked requests produced no feedback. The browser suite checked three rejected contract calls using a settlement transaction hash, another buyer's reference and an already consumed reference. The 80 original pairs retained all 160 client outcomes. The updated settlement comparison includes this extra work. The load study predates it.

**Limits.** The registry proves that an eligible transfer occurred. It does not verify the quoted price, the HTTP exchange, delivery, the reviewer's honesty or one-person-one-wallet ownership. A low-value direct authorization qualifies. The existing local cold-start policy still permits the configured registered provider until its first rating. Escrow uses a different payment path. The public proof demonstration provides no comparable payment attestation, so automatic feedback is disabled on that network.

### Public testnet verification

On Base Sepolia (chain 84532), the [Halo2 verifier deployment](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) consumed 2,959,031 Gas. A [separate proof transaction](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) at block 71,279,248 consumed 636,478 Gas, including 480,270 Gas inside the verification call. The registry recorded a valid proof for agent 1, the submitting validator and the Keccak-256 digest of the EZKL calldata. The deployed verifier runtime matched the local build. This test used one synthetic calibration sample. The first demonstration covered proof verification alone. [Receipt manifest](../contracts/deployments/base-sepolia.json)

### Public payment

On 2026-12-27 a separate buyer purchased the fixed synthetic example for 0.01 test USDC on Base Sepolia (84532). The gateway and CPU prover ran locally. The public x402 facilitator settled the EIP-3009 authorization in [block 77,248,429](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) at 11:39:14 UTC. The token emitted a matching authorization and transfer. Block-level buyer and seller balances changed by −10,000 and +10,000 atomic units. The buyer verified the response natively and sent [the proof transaction](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) at 11:39:17 UTC in block 77,248,444. Both receipts succeeded and reached finality. The settlement used 102,840 Gas. The proof transaction used 636,478 Gas, including 480,270 for verification.

The [read-only verifier](../packages/client-agent/src/sepoliaPurchase.ts) checks the [receipt manifest](../contracts/deployments/base-sepolia-payment.json), reconstructs the request hash using the settlement transaction and proof packet digest, compares all 12 quantized features to the example, and checks the validator-specific record at the receipt block. A subsequent recovery read returned the same record without a new signature. HTTP statuses and native verification are client observations. The chain independently records the transfer, public inputs and verifier verdict. This single test used separate project-controlled wallets and an explicitly pinned provider without reviews. It does not establish third-party demand or testnet reputation eligibility.

## Limitations and future work

The fixed cases measure coverage of known inputs. The original CPU sweep used three proofs per configuration. The 500-order load study covers a single host and predates payment-backed reviews. The upfront ledger coordinates processes sharing one SQLite database. Escrow trials keep separate budgets. Both paths expose quantized features and outputs. Future work could test independently authored messages and measure the cost of delayed refunds. [Testnet procedure](DEVELOPER_GUIDE.md#verification-and-base-sepolia)
