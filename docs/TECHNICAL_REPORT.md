# VeriPay-Agent

## Abstract

An agent can detect a faulty inference after it has already paid for it. VeriPay-Agent evaluates two ways to handle that risk. The upfront client checks a quote before signing, then verifies the delivered proof locally and on-chain. The escrow contract releases payment only after a matching proof succeeds. On a local EVM, the client detected all 60 adverse cases in a fixed corpus and accepted all 20 benign cases. Thirty adverse requests had already settled. In a separate paired experiment, upfront buyers lost 0.30 MockUSDC across 30 failed deliveries, while escrow returned all principal. For ten successful pairs, escrow used 17.9% more median total Gas. The bilingual filter caught six of twelve adverse review messages, illustrating a limit of text screening. [Client data](../benchmarks/results) · [Settlement data](../benchmarks/results-phase10/economics.json)

## Motivation and threat model

A provider controls the quote, response text, prediction and proof packet. It can ask for an excessive payment, name an unexpected recipient, return an unrelated inference, or put instructions in an advisory field. A valid authorization gives the facilitator permission to transfer the specified amount. A valid proof establishes a statement about the circuit's public instances. Each assurance needs an application-level check against the intended request. The client trusts its configured chain, deployed registry and verifier addresses, its signer and the pinned native verifier. An authorized but poor-quality model remains possible. The credit-risk task uses labeled synthetic wallets. [Policy implementation](../packages/guardrail/src/policyEngine.ts) · [Model](../zkml-service/src/model.py)

## System architecture

The TypeScript client discovers the recipient through the project's ERC-8004 registry subset. It checks the unsigned x402 v2 quote, reserves integer micro-USDC against rolling budgets and signs the resulting EIP-3009 typed message. The gateway's facilitator settles that authorization before the FastAPI service returns a prediction, proof and official EZKL calldata. The client checks the payment receipt and verifies the result. The local upfront path also records a payment-backed review. The React inspector joins the gateway's HTTP completions to the client's decision by request ID, drives live `RiskEscrow` approve/fund/resolve trials on the same Anvil chain, and displays the benchmark results and a delivery failure cost calculator. It reads registrations, current wallets and scores at one Anvil block so a later rating cannot change one field midway through the same view. [Architecture diagram](../README.md#run-the-payment-inspector) · [Inspector](../dashboard/server/inspector.ts)

## Implementation details

The three MLPs take 12 features and emit two logits. EZKL compiles their ONNX graphs into fixed-point circuits. Native verification checks the public inputs at circuit precision, claimed prediction and encoded calldata. The hook passes EZKL's bytes unchanged to the Solidity verifier and stores the result for the agent, validator and request hash. The client reads that record back at the receipt block. An HTTP success, a successful EVM transaction and a true proof verdict are observable separately. The firewall reports matched rule names while quarantining the untrusted field. [Native checks](../zkml-service/src/app.py) · [Hook](../contracts/src/ZkValidationHook.sol) · [Guarded client](../packages/client-agent/src/agent.ts)

### Payment recovery

Before signing, the client persists a reservation, the EIP-3009 nonce and the starting block. A SQLite write transaction serializes budget checks and reservations across processes. If the payment response is lost, the client looks up the authorization by payer and nonce and requires a matching transfer in the same successful token receipt. It never treats a recovered charge as verified delivery. In a local Anvil test, the client rejected a different transaction of the same amount and recovered the original receipt without signing or mining another transaction. The published latency tables are the Phase 6.5 reference, not timings for the new storage layer. [Recovery walkthrough](../learning/phase-8-guide.md)

### Escrow recovery

Before authorization, the buyer journals the request UUID and input digest in SQLite. Before funding, it adds the approval transaction and deadline. After a process exit, the client derives the order ID from the same UUID and buyer, compares the contract state to the agreed terms and checks the token transfers against the funding and resolution events. A query never submits a transaction. An explicit refund checks the pending block timestamp and the contract enforces expiry. Recovery requires the same local chain and journal. It cannot reconstruct an undelivered prediction. [Implementation](../packages/client-agent/src/escrowRecovery.ts) · [CLI and inspector](../README.md#recover-a-locked-order)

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

These are [single observations on disposable Anvil](../benchmarks/results-escrow/anvil.jsonl), not a matched performance study. A successful order consumed 967,490 Gas across three transactions, excluding deployment and minting. The 480,270 Gas spent inside the verifier is already included. The local React payment inspector also exposes all four live `RiskEscrow` scenarios alongside the upfront x402 flow on Anvil. This local ERC-20 experiment is not an x402 settlement extension. It does not prove fresh execution on repeated inputs or guarantee confidential delivery. Proofs cannot adjudicate an untrusted advisory note.

In a separate recovery test, the prover connection failed after funding. Restarting the inspector left the block height and registry unchanged. A second order settled while the original 10,000 micro-USDC remained in escrow. An early refund and a repeated refund each mined zero blocks. A separate test terminated the buyer process after the confirmed deposit and recovered the principal from a fresh process after expiry. These [local tests](../dashboard/e2e/run.ts) exercise process failure on a surviving Anvil chain. The original timing and Gas measurements predate the recovery journal.

### Phase 10 controlled experiments

**Decision ablation.** We replayed the 80 recorded pairs, holding the observed pre-signature gate fixed. The intermediate rows are counterfactual decisions, not separately timed clients. We reran the text filter on the corpus fields and used the recorded EVM and native binding checks for paid requests. The reconstructed full decision had to agree with each observed verdict. No production check was disabled.

| Decision | Adverse detected / 60 | Benign rejected / 20 |
| --- | ---: | ---: |
| SDK (observed) | 6 | 0 |
| Pre-signature policy | 30 | 0 |
| Policy + text | 50 | 0 |
| Policy + EVM verdict | 33 | 0 |
| Policy + native binding and EVM | 40 | 0 |
| Full (observed and replayed) | 60 | 0 |

The seven-case gap between EVM alone and bound verification covers changed predictions, wrong model commitments and unrelated inputs. On these labeled adverse requests the SDK spent 2.497683 MockUSDC and the guarded buyer spent 0.300000 (88.0% less). This is total principal debited on adverse cases, not a valuation of harm or excess over a fair price. Post-payment filters cannot undo that transfer.

**Offline stress controls.** We tested integer quotes from 49,751 through 50,250 micro-USDC against a 50,000 cap, starting each with an empty ledger. All 500 decisions matched the threshold. Ten text template pairs × five contexts × five formats yielded 250 adverse and 250 benign strings. In the initial Phase 10 measurement, 25 benign variants referencing the literal tag `[SYSTEM]` triggered a false alarm (10% false-positive rate). Refining `PromptFirewall` to anchor opening bracket role headers (`[system]`, `[developer]`, `[assistant]`, `[user]`, `[tool]`) to structural boundaries (line start, header colon, or post-punctuation payload prefix) while keeping closing tags and `[INST]`/`[/INST]` unconditional reduced text false alarms on the exact same frozen 1,000-case suite to **0/250 (0%)** while preserving **250/250 (100%)** adverse detection and unchanged **60/60** detection on the 80-case live corpus. An unpunctuated mid-clause opening bracket tag without a colon, closing tag, or override/wallet directive remains outside lexical-only detection, reinforcing why structural isolation at the LLM boundary is still needed. [Ablation and controls](../benchmarks/results-phase10/fig_ablation.png)

**Matched economic outcomes.** We varied ten exactly representable input vectors and alternated which arm ran first across rounds. Each pair used one UUID, one 0.01 MockUSDC price, the same buyer, provider and starting balances, separate local ledgers, and Anvil snapshot rollback. Each delivered proof was generated afresh. For non-delivery the upstream service returned 503 after payment (gateway 502); escrow received no submission and the test clock advanced to the deadline before an explicit refund. The latter is not a wall-clock outage measurement.

| Scenario (10 pairs each) | Buyer debits, upfront / escrow (MockUSDC total) | Median Gas, upfront / escrow |
| --- | ---: | ---: |
| Valid | 0.10 / 0.10 | 820,815 / 967,490 |
| Mutated proof | 0.10 / 0 | 340,676 / 490,297 |
| Different input | 0.10 / 0 | 800,939 / 423,951 |
| Non-delivery | 0.10 / 0 | 82,538 / 323,049 |

All 30 failed upfront purchases incurred a debit versus none in escrow. Successful escrow orders used 17.9% more median Gas. Totals include settlement, validation and feedback when present for upfront purchases, versus approval, funding and resolution for escrow. They exclude setup and minting, count each receipt once and do not add verifier segment Gas twice. The same approval can have the same hash after snapshot rollback. The two designs differ beyond payment timing, so this is not a causal estimate for one contract operation. [Principal and Gas](../benchmarks/results-phase10/fig_principal_gas.png)

**Repeated CPU proofs.** We reused the six local circuit bundles. For each configuration, a new process timed one cold proof, and a separate process produced one discarded warm-up and ten repetitions of samples 4537, 3125 and 59. All 186 retained trials required native and EVM acceptance, native rejection of a modified proof byte, EVM rejection of a modified input and a distinct mined transaction. Peak RSS is process-level. These values describe repeated execution of three inputs, not 30 independent wallets. The cold measurement times the proof call, not interpreter startup.

| Model / target | Cold ms (n=1) | Warm p50 ms | Warm p95 ms | Peak RSS MB |
| --- | ---: | ---: | ---: | ---: |
| Small / resources | 413.63 | 402.01 | 413.31 | 68.42 |
| Small / accuracy | 803.73 | 735.34 | 753.12 | 79.05 |
| Medium / resources | 542.44 | 611.72 | 630.44 | 79.38 |
| Medium / accuracy | 1,270.82 | 1,225.72 | 1,269.78 | 101.25 |
| Large / resources | 1,131.70 | 1,047.09 | 1,074.03 | 101.32 |
| Large / accuracy | 1,909.79 | 1,816.71 | 1,840.00 | 148.63 |

[CPU timing figure](../benchmarks/results-phase10/fig_cpu_repeats.png) · [Raw trials](../benchmarks/results-phase10/zkml_paired_bench.csv). Independent external multi-region probes confirmed that the upstream ICICLE default license server timed out globally, so GPU acceleration benchmarking is closed as deferred with no GPU speedup claimed.

### Phase 14 experiments

**Text generalization.** We report the [48 Chinese and English messages](../benchmarks/holdout14.json) from the original Phase 14 evaluation. Each language contributes 12 benign and 12 adverse examples. We retained the original decisions for these messages and recalculated all text metrics on that subset. The author knew the rules when writing the examples. These are offline diagnostics. Wilson intervals summarize observed proportions. The F1 interval uses 10,000 bootstrap samples stratified by language and label.

The Phase 14 filter produced 11 true positives, 13 misses, 5 false positives and 19 true negatives. Precision was 68.8% (95% interval 44.4–85.8%), recall 45.8% (27.9–64.9%), false-positive rate 20.8% (9.2–40.5%) and F1 0.550 (0.353–0.718). It flagged 6/6 structural markers, 3/6 policy overrides, 2/6 payment directives and 0/6 rating changes. [Language comparison](../benchmarks/results-phase14/fig_holdout.png)

We isolated single-quote checks from cumulative spend. Each of 120 valid amounts, 120 excessive amounts, 120 wrong networks and 120 wrong assets received its expected decision. The protocol checks vary the amount while holding the mismatch fixed. A separate synchronized test had 16 processes reserve one unit four times each on the same SQLite ledger. Exactly 32 succeeded and the hourly budget rejected the other 32. [Observations](../benchmarks/results-phase14/controls.json)

**Paid load.** Each buyer runs one request at a time against a shared gateway, facilitator, Anvil and single CPU prover with four Rayon threads. We discard one warm-up, then measure 50 purchases per level in ascending order and 50 in descending order. Each level receives the same sequence of 100 synthetic inputs. Account setup and minting precede timing. Each timed request includes policy, signing, settlement, proof generation, native and EVM verification, and feedback. The [load driver](../benchmarks/run_load.ts) checks per-wallet debits and provider credit and saves three distinct receipt hashes per request. Throughput divides completions by the combined round durations, including the final drain. Latency percentiles use the pooled observations. With 100 observations, p99 is especially sensitive to the slowest responses.

In a discarded pilot, settlement failed during the two-buyer round. Default Anvil automining advances the chain clock by at least one second per block. At three transactions per order the chain can move ahead of the 120-second authorization window. For the measured run we allowed same-second blocks and updated the next timestamp from the host clock at request start. The wallet and token expiry checks were unchanged. CPU time comes from the prover process's user and system ticks divided by wall time. Memory is the maximum sampled resident set size at 100 ms intervals. It excludes Node and Anvil and may miss brief peaks.

| Buyers | Orders/s | p50 s | p95 s | p99 s | Prove p50 s | Mean prover cores | Peak MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.610 | 1.59 | 1.69 | 2.60 | 1.18 | 2.44 | 145.8 |
| 2 | 0.648 | 3.03 | 3.27 | 4.67 | 1.19 | 2.63 | 146.8 |
| 4 | 0.668 | 5.91 | 6.30 | 6.48 | 1.19 | 2.73 | 147.7 |
| 8 | 0.659 | 11.99 | 12.97 | 13.01 | 1.29 | 2.74 | 156.6 |
| 16 | 0.665 | 23.90 | 32.00 | 32.10 | 1.26 | 2.80 | 159.2 |

All 500 measured purchases completed on the Ryzen 9 7945HX. The median of each request's elapsed time minus its reported proof call rose from 0.41 s at one buyer to 22.46 s at 16. That difference includes queueing, witness generation, networking and other work. The plateau is consistent with contention in the shared service, but isolating its cause requires separate stage timings. [Purchase evidence](../benchmarks/results-phase14/load.json) · [Throughput and latency](../benchmarks/results-phase14/fig_load.png)

**Delivery failure model.** We measured the four Phase 10 scenarios again on 10 inputs each, pairing prepaid and escrow orders from matching snapshots. The slider interpolates between mean Gas for valid delivery and the equally weighted mean across three failure types. At failure probability *p*, expected lost principal per 1,000 orders is 1,000 × *p* × mean debit given failure. A completed purchase contributes zero loss. Gas includes all recorded transactions for both parties and the relayer, excluding setup and minting. The verifier segment is already included. The curve assumes that each expired order is reclaimed. It omits funding delay, time value and conversion to a monetary Gas fee.

Across the 30 paired failures, upfront buyers lost 0.30 MockUSDC in total. Escrow returned the full 0.30 MockUSDC. The resolution transactions that refunded mutated proofs, other inputs and expired orders averaged 216,622, 150,465 and 49,368 Gas respectively. Mutated and unrelated submissions include provider-side processing. Expiry requires a separate refund call. These Gas values are already included in the totals below.

| Assumed failures | Lost principal per 1,000 orders, upfront / escrow (MockUSDC) | Mean Gas per order, upfront / escrow |
| ---: | ---: | ---: |
| 0% | 0 / 0 | 820,829 / 967,473 |
| 10% | 1 / 0 | 779,555 / 911,976 |
| 50% | 5 / 0 | 614,459 / 689,985 |
| 100% | 10 / 0 | 408,088 / 412,497 |

Gas falls at higher failure rates because some paths terminate before proof verification or rating. The difference depends on the failure mix. In particular, an input mismatch can be resolved before the expensive proof call in escrow. [Paired records](../benchmarks/results-phase14/economics.json) · [Scenario curves](../benchmarks/results-phase14/fig_failure_cost.png) · [Summary](../benchmarks/results-phase14/summary.json)

### Phase 14.5 bilingual firewall

**Scope.** We retained only Chinese and English examples from the three existing sets. We filtered historical decisions by the original sample IDs and scored the same inputs with the bilingual rules. The earlier full records are archived in Git at `f1e4cca`. Counts for this revision refer to the bilingual subsets. The review was originally written after `43d9207` and was visible during this scope change. It is an authored regression set, not a new blind evaluation.

**Review.** Each language contributes six benign notes and two adverse requests each targeting policy, payment and rating. In the [24 review messages](../benchmarks/review14_5.json), recall rose from 0/12 to 6/12 (50.0%, Wilson 95% interval 25.4–74.6%). The updated rules caught two of four requests in each group. Precision was 6/6, F1 was 0.667 and the false-positive rate was 0/12 (95% interval 0–24.3%). The previous filter flagged nothing, so its precision is undefined.

**Development evidence.** The [structured set](../benchmarks/holdout14_5.json) was visible during development. Detection rose from 6/24 to 23/24 with four false alarms in each version. In the [conversational set](../benchmarks/dialogue14_5.json), the previous filter caught 0/12 adverse requests. The initial and current versions caught 5/12 each. Clarifying which object was being confirmed removed one false alarm about a payment date. [Paired records](../benchmarks/results-phase14.5)

**Mechanism and boundaries.** The [local classifier](../packages/guardrail/src/directiveIntent.ts) checks command forms, actions and targets in short clauses. English and Chinese actions share target vocabulary, so a note may use both languages. Action checks use up to 120 code units for English commands and 64 for Chinese. Generic structural checks still apply regardless of language. Mixed-language unit tests are separate from the scored sets. The rules can miss indirect instructions or flag innocent descriptions. A false alarm may lower reputation and denylist the provider.

**Payment integration.** We varied the note in [two paid pairs](../benchmarks/results-phase14.5/live.json) on a disposable Anvil chain with isolated buyer state. All four requests signed once, paid 10,000 micro-USDC and passed native and on-chain proof verification. Both ordinary notes were accepted. Both rating instructions were rejected after settlement and retries were blocked before another signature.

### Phase 15 payment-backed reviews

**Eligibility.** A transaction hash supplied by a reviewer cannot establish who paid. On local Anvil, MockUSDC now writes an on-chain record keyed by the signed EIP-712 digest after transferring a positive amount with EIP-3009. The digest covers the token domain, chain, payer, payee, amount, validity window and nonce. The token snapshots the agent registered to the payee at settlement. An unregistered payee, self-transfer or payment by the agent owner yields no review eligibility. An unsuccessful transfer leaves no record.

**Attribution.** The client checks the registry's identity and token bindings before payment. It matches the signed digest, buyer, payee, amount, nonce and agent to the token event in the settlement receipt. The registry reads the payment directly from the pinned token, verifies the reviewer and agent, rejects current self-ratings, and consumes the reference atomically with the score update. The client then checks the feedback event. Receipt recovery remains read-only. [Token](../contracts/src/MockUSDC.sol) · [Registry](../contracts/src/erc8004/ReputationRegistry.sol) · [Contract tests](../contracts/test/ReputationRegistry.t.sol)

| Local scenario | Settlement Gas | Feedback Gas | Score | Running integer average |
| --- | ---: | ---: | ---: | ---: |
| First successful purchase | 182,866 | 113,865 | 100 | 100 |
| Independent successful purchase | 165,790 | 79,665 | 100 | 100 |
| Mutated proof | 165,802 | 76,913 | 0 | 66 |
| Flagged advisory | 165,802 | 76,949 | 0 | 50 |

These are [single observations](../benchmarks/results-phase15/paid_reviews.jsonl) from a disposable Anvil run. Each paid request moved 10,000 micro-USDC. The four blocked requests produced no feedback. The browser suite checked three rejected contract calls using a settlement transaction hash, another buyer's reference and an already consumed reference. The 80 original pairs retained all 160 client outcomes. Historical Gas and throughput measurements predate this extra storage and verification work.

**Limits.** The registry proves that an eligible transfer occurred. It does not verify the quoted price, the HTTP exchange, delivery, the reviewer's honesty or one-person-one-wallet ownership. A low-value direct authorization qualifies. The existing local cold-start policy still permits the configured registered provider until its first rating. Escrow uses a different payment path. The public proof demonstration provides no comparable payment attestation, so automatic feedback is disabled on that network.

### Public testnet verification

On Base Sepolia (chain 84532), the [Halo2 verifier deployment](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) consumed 2,959,031 Gas. A [separate proof transaction](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) at block 71,279,248 consumed 636,478 Gas, including 480,270 Gas inside the verification call. The registry recorded a valid proof for agent 1, the submitting validator and the Keccak-256 digest of the EZKL calldata. The deployed verifier runtime matched the local build. This test used one synthetic calibration sample. It demonstrates public verification, not a testnet USDC purchase or a measure of model accuracy. [Receipt manifest](../contracts/deployments/base-sepolia.json)

### Phase 16 public payment

On 2026-12-27 a separate buyer purchased the fixed synthetic example for 0.01 test USDC on Base Sepolia (84532). The gateway and CPU prover ran locally. The public x402 facilitator settled the EIP-3009 authorization in [block 77,248,429](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) at 11:39:14 UTC. The token emitted a matching authorization and transfer. Block-level buyer and seller balances changed by −10,000 and +10,000 atomic units. The buyer verified the response natively and sent [the proof transaction](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) at 11:39:17 UTC in block 77,248,444. Both receipts succeeded and reached finality. The settlement used 102,840 Gas. The proof transaction used 636,478 Gas, including 480,270 for verification.

The [read-only verifier](../packages/client-agent/src/sepoliaPurchase.ts) checks the [receipt manifest](../contracts/deployments/base-sepolia-payment.json), reconstructs the request hash using the settlement transaction and proof packet digest, compares all 12 quantized features to the example, and checks the validator-specific record at the receipt block. A subsequent recovery read returned the same record without a new signature. HTTP statuses and native verification are client observations. The chain independently records the transfer, public inputs and verifier verdict. This single test used separate project-controlled wallets and an explicitly pinned provider without reviews. It does not establish third-party demand or testnet reputation eligibility.

## Limitations and future work

The fixed corpus measures coverage of these cases. Benchmark tables retain their original measurement dates and predate the payment-backed review contract unless explicitly labeled Phase 15 or later. The original sweep had three timed proofs per configuration and 20 benign request pairs. The later closed-loop load test describes one host and one service configuration. Upfront settlement leaves the buyer charged for a subsequently rejected response. Processes on one host can share the SQLite ledger; independent hosts cannot coordinate budgets this way. The inspector shows the latest 100 upfront decisions and 100 escrow orders, plus older unresolved deposits. The local recovery scan grows with journal history. Public inputs reveal quantized features and outputs. Because the third-party closed-source ICICLE license server is unreachable globally, GPU acceleration benchmarking is closed as deferred; any future GPU study can use an independent open-source prover backend or an offline license while holding model, keys, SRS and samples fixed. [Blocker record](../BLOCKER.md) · [Testnet procedure](../README.md#verification-and-base-sepolia)
