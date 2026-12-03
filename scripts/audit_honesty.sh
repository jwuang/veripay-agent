#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ -d "$PWD/.tools/foundry" ]]; then
  export PATH="$PWD/.tools/foundry:$PATH"
fi
export UV_CACHE_DIR="${UV_CACHE_DIR:-$PWD/.cache/uv}"
uv run --project zkml-service --locked python scripts/test_audit_honesty.py
exec uv run --project zkml-service --locked python -u scripts/audit_honesty.py
