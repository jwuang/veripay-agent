# VeriPay-Agent

Phase 0 sets up the TypeScript, Python, and Solidity toolchains. No payment, proof, or on-chain logic runs in these checks.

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

These checks do not require a `.env` file. The public keys in `.env.example` are for local Anvil only.
