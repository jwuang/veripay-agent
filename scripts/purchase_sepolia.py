"""Start an isolated loopback prover only for a rehearsal or explicit purchase."""
import argparse
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from demo_local import ROOT, ZKML, local_port, ready, service, zkml_json


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    modes = parser.add_mutually_exclusive_group()
    for name in ("--init-buyer", "--check", "--buy", "--verify", "--recover"):
        modes.add_argument(name, action="store_true")
    args = parser.parse_args()
    mode = next(("--" + k.replace("_", "-") for k, v in vars(args).items() if v), "--check")
    env = dict(os.environ, NETWORK_MODE="base-sepolia", BASE_SEPOLIA_RPC_URL="https://sepolia.base.org",
               DEPLOYMENTS_FILE=str(ROOT / "contracts/deployments/base-sepolia.json"),
               X402_FACILITATOR_URL="https://x402.org/facilitator", MIN_REPUTATION_SCORE="60")
    cmd = ["pnpm", "--filter", "@veripay/client-agent", "exec", "node", "--import", "tsx",
           "src/sepoliaPurchase.ts", mode]
    if mode in ("--init-buyer", "--verify", "--recover"):
        return subprocess.call(cmd, cwd=ROOT, env=env)
    port = local_port()
    url = f"http://127.0.0.1:{port}"
    prover_env = dict(os.environ, VERIPAY_PROVER_DEVICE="cpu", UV_CACHE_DIR=str(ROOT / ".cache/uv"))
    for key in ("BASE_SEPOLIA_CLIENT_PRIVATE_KEY", "BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY",
                "ENABLE_ICICLE_GPU", "ICICLE_BACKEND_INSTALL_DIR"):
        prover_env.pop(key, None)
    with TemporaryDirectory(prefix="veripay-testnet-") as directory:
        with service(["uv", "run", "--locked", "uvicorn", "--app-dir", "src", "app:app",
                      "--host", "127.0.0.1", "--port", str(port)], ZKML, prover_env, Path(directory) / "prover.log") as proc:
            ready(proc, lambda: zkml_json(url, "/health")["status"] == "ok")
            return subprocess.call(cmd, cwd=ROOT, env=dict(env, ZKML_SERVICE_URL=url))


if __name__ == "__main__":
    raise SystemExit(main())
