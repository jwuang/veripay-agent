# VeriPay-Agent

Phase 0 sets up the TypeScript, Python, and Solidity toolchains. Phase 1 adds the TypeScript schemas, payment policy, and prompt firewall. Neither phase sends a transaction or generates a proof.

## Prerequisites

- Node.js 20 or newer and pnpm 9 or newer.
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
pnpm -r --if-present run typecheck
```

- `@veripay/shared` validates risk requests and responses, policy configuration, and the fields of an x402 v2 quote needed by the payment policy. Shape validation does not verify a zk proof.
- `PolicyEngine.evaluate(quote, { requestId, nonce })` takes a stable, client-generated UUID and an optional authorization nonce. Reuse the request ID on retries. The engine validates the quote and reserves allowed amounts in integer micro-USDC before returning approval. It only approves the returned quote, not unvalidated fields from the server. Required reputation checks use an injected registry lookup and deny on failure.
- Keep one `SpendLedger` per wallet in the process. An approval counts against the hourly and daily windows even if no payment settles. Replay IDs remain recorded for the lifetime of that ledger. This phase does not persist state across restarts or coordinate multiple processes.
- `PromptFirewall.inspect(text)` checks one untrusted field at a time. Its text rules inspect one layer of contiguous Base64 candidates, including Unicode formatting characters in decoded UTF-8 text. A flagged field is replaced with an empty string. A field that passes is still untrusted data and cannot grant payment authority.

The [Phase 1 guide](learning/phase-1-guide.md) traces a payment decision and includes experiments with the spending cap and text quarantine.
