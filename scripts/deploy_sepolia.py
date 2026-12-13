"""Run the Base Sepolia broadcaster or rehearse its complete path on a disposable Anvil."""
import argparse
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from demo_local import ROOT, local_anvil


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--rehearse", action="store_true", help="verify locally using an ephemeral funded signer")
    mode.add_argument("--init-wallet", action="store_true", help="create a test-only signer in a new ignored .env")
    mode.add_argument("--check", action="store_true", help="read network and optional wallet balance without signing")
    args = parser.parse_args()
    env = dict(os.environ, PATH=str(ROOT / ".tools/foundry") + os.pathsep + os.environ["PATH"])
    if (ROOT / ".tools/solc/solc").is_file():
        env.setdefault("FOUNDRY_SOLC", str(ROOT / ".tools/solc/solc"))
    command = ["pnpm", "--filter", "@veripay/shared", "exec", "node", "--import", "tsx", "deploy_sepolia.ts"]
    if not args.rehearse:
        if args.init_wallet:
            command.append("--init-wallet")
        elif args.check:
            command.append("--check")
        raise SystemExit(subprocess.run(command, cwd=ROOT, env=env).returncode)
    with TemporaryDirectory(prefix="veripay-rehearsal-") as tmp:
        work = Path(tmp)
        with local_anvil(work, env) as wrong:
            denied = subprocess.run([*command, "--rehearsal", tmp], cwd=ROOT, env=dict(env, BASE_SEPOLIA_RPC_URL=wrong),
                                    capture_output=True, text=True)
            if not denied.returncode or "Expected chain 84532" not in denied.stdout + denied.stderr:
                raise RuntimeError("Wrong-chain test failed: " + denied.stdout + denied.stderr)
            print("Sepolia rehearsal: wrong chain rejected before signing", flush=True)
        with local_anvil(work, env, 84532) as url:
            subprocess.run([*command, "--rehearsal", tmp], cwd=ROOT, env=dict(env, BASE_SEPOLIA_RPC_URL=url), check=True)


if __name__ == "__main__":
    main()
