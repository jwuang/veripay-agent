"""Run the four Phase 4 HTTP scenarios on a disposable Anvil and a real EZKL service."""

from contextlib import ExitStack, contextmanager
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
ZKML = ROOT / "zkml-service"
HTTP = build_opener(ProxyHandler({}))


def local_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def rpc(url, method, params=()):
    req = Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                  headers={"Content-Type": "application/json"})
    with HTTP.open(req, timeout=3) as response:
        payload = json.load(response)
    if "error" in payload:
        raise RuntimeError(payload["error"]["message"])
    return payload["result"]


@contextmanager
def service(cmd, cwd, env, log):
    with log.open("w") as output:
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            yield proc
        except BaseException:
            print(log.read_text(), flush=True)
            raise
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()


def ready(proc, probe):
    until = monotonic() + 60
    while proc.poll() is None and monotonic() < until:
        try:
            if probe():
                return
        except (OSError, URLError):
            pass
        sleep(0.1)
    raise RuntimeError("Local service failed readiness check")


@contextmanager
def local_anvil(work, env, chain_id=31337):
    port = local_port()
    url = f"http://127.0.0.1:{port}"
    with service(["anvil", "--host", "127.0.0.1", "--port", str(port), "--chain-id", str(chain_id),
                  "--silent"], ROOT, env, work / "anvil.log") as node:
        ready(node, lambda: rpc(url, "web3_clientVersion").lower().startswith("anvil/"))
        if int(rpc(url, "eth_chainId"), 16) != chain_id or int(rpc(url, "eth_blockNumber"), 16) != 0:
            raise RuntimeError("Expected a fresh local Anvil chain")
        yield url


def run(benchmark=False, dashboard=False, dashboard_test=False):
    env = dict(os.environ, NETWORK_MODE="local",
               PATH=str(ROOT / ".tools/foundry") + os.pathsep + os.environ["PATH"])
    env.setdefault("UV_CACHE_DIR", str(ROOT / ".cache/uv"))
    compiler = ROOT / ".tools/solc/solc"
    if compiler.is_file():
        env["FOUNDRY_SOLC"] = str(compiler)
    uv = ["uv", "run", "--locked"]
    verifier = ROOT / "contracts/src/Halo2Verifier.sol"
    bundle = ZKML / "artifacts/by-verifier" / sha256(verifier.read_bytes()).hexdigest()
    if not all((bundle / name).is_file() for name in ("network.compiled", "settings.json", "pk.key", "vk.key", "kzg.srs", "manifest.json", "calldata.hex")):
        if not (ZKML / "artifacts/network.onnx").is_file():
            subprocess.run([*uv, "python", "src/train_and_export.py"], cwd=ZKML, env=env, check=True)
        subprocess.run([*uv, "python", "src/setup_ezkl.py"], cwd=ZKML, env=env, check=True)
    model = "0x" + sha256(verifier.read_bytes()).hexdigest()
    with TemporaryDirectory(prefix="veripay-phase4-") as tmp, ExitStack() as stack:
        work = Path(tmp)
        contracts = work / "contracts"
        for name in ("src", "script"):
            shutil.copytree(ROOT / "contracts" / name, contracts / name)
        shutil.copyfile(ROOT / "contracts/foundry.toml", contracts / "foundry.toml")
        (contracts / "lib").symlink_to(ROOT / "contracts/lib", target_is_directory=True)
        url = stack.enter_context(local_anvil(work, env))
        deployer = rpc(url, "eth_accounts")[0]
        subprocess.run(["forge", "script", "script/DeployLocal.s.sol:DeployLocal", "--rpc-url", url, "--chain", "31337",
                        "--sender", deployer, "--unlocked", "--broadcast"], cwd=contracts, env=env, check=True)
        broadcast = json.loads((contracts / "broadcast/DeployLocal.s.sol/31337/run-latest.json").read_text())
        receipts = [rpc(url, "eth_getTransactionReceipt", [r["transactionHash"]]) for r in broadcast["receipts"]]
        if len(receipts) != 6 or any(not r or r["status"] != "0x1" for r in receipts):
            raise RuntimeError("Local deployment did not mine all six transactions")
        print(f"Anvil deployment: {len(receipts)} successful receipts, {sum(int(r['gasUsed'], 16) for r in receipts)} gas", flush=True)
        zk_port = local_port()
        zk_url = f"http://127.0.0.1:{zk_port}"
        prover = stack.enter_context(service([*uv, "uvicorn", "--app-dir", "src", "app:app", "--host", "127.0.0.1",
                                             "--port", str(zk_port)], ZKML, env, work / "zkml.log"))
        def healthy():
            with HTTP.open(zk_url + "/health", timeout=3) as response:
                return json.load(response)["modelCommitment"] == model
        ready(prover, healthy)
        env.update(LOCAL_RPC_URL=url, ZKML_SERVICE_URL=zk_url, DEPLOYMENTS_FILE=str(contracts / "deployments/local.json"),
                   DENYLIST_DIR=str(work / "denied"), MIN_REPUTATION_SCORE="60", LOCAL_CLIENT_ADDRESS="", LOCAL_RELAYER_ADDRESS="")
        if dashboard_test:
            client = ["@veripay/dashboard", "exec", "node", "--import", "tsx", "--test",
                      "--test-reporter=spec", "--test-reporter-destination=stdout"]
            if report := env.get("DASHBOARD_JUNIT"):
                client.extend(["--test-reporter=junit", "--test-reporter-destination=" + str(Path(report).resolve())])
            client.append("e2e/run.ts")
        elif dashboard:
            client = ["@veripay/dashboard", "exec", "node", "--import", "tsx", "server/main.ts"]
        elif benchmark:
            client = ["@veripay/benchmarks", "exec", "node", "--import", "tsx", "run_security_bench.ts", "--local-stack"]
        else:
            client = ["@veripay/client-agent", "exec", "node", "--import", "tsx", "demo.ts"]
        subprocess.run(["pnpm", "--filter", *client], cwd=ROOT, env=env, check=True)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: exit(143))
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    for option in ("--benchmark", "--dashboard", "--dashboard-test"):
        mode.add_argument(option, action="store_true")
    run(**vars(parser.parse_args()))
