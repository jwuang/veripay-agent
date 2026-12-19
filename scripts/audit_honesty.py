"""Repository checks for scripts/audit_honesty.sh. Run from the Git root."""

import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic
import xml.etree.ElementTree as ET


class AuditError(Exception):
    pass


def git(*args):
    return subprocess.check_output(["git", *args])


def git_paths(*args):
    return [Path(os.fsdecode(p)) for p in git(*args).split(b"\0") if p]


def check_sources():
    benchmark_code = [f":(glob)benchmarks/**/*.{ext}" for ext in ("py", "ts", "js", "mjs")]
    inspector_code = [":(glob)dashboard/server/**", "packages/shared/deploy_sepolia.ts"]
    production = [":(glob)**/src/**", *benchmark_code, *inspector_code]
    excluded = [f":(exclude,glob)**/{pattern}" for pattern in (
        "test/**", "tests/**", "__tests__/**", "*.test.*", "*.spec.*", "*.t.sol", "test_*.py", "*_test.py",
    )]
    shortcuts = r"TODO|FIXME|stub|placeholder|hard[-_ ]?coded|return[[:space:]]+true[[:space:]]*;[[:space:]]*//"
    payment_and_proof = ["src/**", "packages/**/src/**", "contracts/src/**", "zkml-service/src/**", *benchmark_code, *inspector_code]
    for view in ("--cached", "--untracked"):
        for pattern, paths in [(shortcuts, production), (r"Math[[:space:]]*\.[[:space:]]*random\b", payment_and_proof)]:
            cmd = ["git", "grep", view, "-IilE", "-e", pattern, "--", *paths, *excluded]
            result = subprocess.run(cmd, stdout=subprocess.PIPE)
            if result.returncode == 0:
                raise AuditError(f"forbidden source marker ({view}) in {os.fsdecode(result.stdout).strip()}")
            if result.returncode != 1:  # Git grep uses 1 for a successful scan with no matches.
                result.check_returncode()
    print("Source markers: clean (index and working tree)")


# Fingerprints of the two public Anvil example keys, restricted to their labelled lines.
ANVIL_EXAMPLES = {
    b"DEPLOYER": "59891c96881dfbcf7d2ddc270b7813e666694fbbffe8ddd2736bf91c1b0e85d4",
    b"CLIENT": "bca4c2c0761d850f0c403a699280f70f86ab6659a611ada431019203cd66098f",
}
HEX_KEY = rb"(?:0x)?[0-9a-fA-F]{64}\b"
KEY_MATERIAL = re.compile(
    rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|"
    rb"(?:(?:private|secret|signer|deployer|wallet|client)[ _-]?key[\w\x22' \t:=-]*|"
    rb"(?:privateKeyToAccount|new\s+Wallet)\s*\(\s*[\x22']?)" + HEX_KEY
    + rb"|^\s*[\x22']?" + HEX_KEY + rb"[\x22']?\s*$", re.I,
)


def check_staged_secrets():
    paths = git_paths("diff", "--cached", "--no-renames", "--name-only", "--diff-filter=ACMT", "-z")
    for path in paths:
        name = path.name.lower()
        example = name == ".env.example"
        env_file = name == ".env" or name.startswith(".env.")
        if ((env_file and not example) or path.suffix.lower() in {".key", ".pem", ".p12", ".pfx", ".srs"}
                or name in {"id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"}):
            raise AuditError(f"forbidden staged path: {path}")
        if git("ls-files", "--stage", "--", str(path)).startswith(b"160000 "):
            continue  # A submodule entry stores a commit ID, not a file.
        for number, line in enumerate(git("show", f":{path}").splitlines(), 1):
            if path == Path(".env.example"):
                item = re.fullmatch(rb"# LOCAL_ANVIL_ONLY_(DEPLOYER|CLIENT)_PRIVATE_KEY=0x([0-9a-fA-F]{64})", line)
                if item and hashlib.sha256(bytes.fromhex(item[2].decode())).hexdigest() == ANVIL_EXAMPLES[item[1]]:
                    continue
            if KEY_MATERIAL.search(line) or (example and re.search(HEX_KEY, line)):
                raise AuditError(f"possible private key in staged {path}:{number} (value withheld)")
    print(f"Staged credentials: checked {len(paths)} changed path(s)")


def active_phase():
    rows = re.findall(r"^- \[([ x~])\] Phase ([0-6])\b", Path("PROGRESS.md").read_text(), re.M)
    if sorted(int(n) for _, n in rows) != list(range(7)):
        raise AuditError("PROGRESS.md must track Phase 0 through Phase 6")
    return max((int(n) for mark, n in rows if mark != " "), default=0)


def check_verifier(phase):
    verifier = Path("contracts/src/Halo2Verifier.sol")
    if phase < 2 and not verifier.exists() and not Path("zkml-service/src/setup_ezkl.py").exists():
        print("Halo2Verifier: due in Phase 2")
        return
    if not verifier.is_file():
        raise AuditError(f"missing Phase 2 verifier: {verifier}")
    lines = len(verifier.read_bytes().splitlines())
    if lines <= 200:
        raise AuditError(f"{verifier} has {lines} lines; expected > 200")
    print(f"Halo2Verifier: {lines} lines")


def passed_cases(report, minimum_cases=1, required_cases=()):
    root = ET.parse(report).getroot()
    cases = list(root.iter("testcase"))
    problems = ("skipped", "failure", "error", "disabled")
    for case in cases:
        for problem in problems:
            if case.find(problem) is not None:
                raise AuditError(f"{case.get('name')}: {problem}")
    for suite in [*root.iter("testsuite"), *root.iter("testsuites")]:
        for field in ("skipped", "failures", "errors", "disabled"):
            if int(suite.get(field, 0)) != 0:
                raise AuditError(f"{suite.get('name', 'suite')}: {field}={suite.get(field)}")
    if len(cases) < minimum_cases:
        raise AuditError(f"expected at least {minimum_cases} executed test case(s), found {len(cases)}")
    names = {case.get("name", "").partition("(")[0] for case in cases}
    if missing := set(required_cases) - names:
        raise AuditError(f"missing mandatory test case(s): {', '.join(sorted(missing))}")
    return len(cases)


def run_suite(label, command, cwd, report, *, junit_stdout=False, minimum_cases=1, required_cases=()):
    print(f"$ (cd {cwd} && {shlex.join(command)})", flush=True)
    start = monotonic()
    if junit_stdout:
        with report.open("wb") as output:
            result = subprocess.run(command, cwd=cwd, stdout=output)
        if result.returncode:
            sys.stderr.buffer.write(report.read_bytes())
        result.check_returncode()
    else:
        subprocess.run(command, cwd=cwd, check=True)
    count = passed_cases(report, minimum_cases, required_cases)
    print(f"{label}: {count} passed, 0 skipped ({monotonic() - start:.3f}s wall)")


def passed_demo(transcript):
    expected = {
        "happy": "accepted", "overcharge": "blocked", "fake_proof": "rejected", "prompt_injection": "rejected",
        "fake_proof_denylist_retry": "blocked", "prompt_injection_denylist_retry": "blocked",
        "independent_happy": "accepted", "low_reputation": "blocked",
    }
    seen = {}
    for line in transcript.splitlines():
        if not line.startswith('{"scenario":'):
            continue
        row = json.loads(line)
        name = row["scenario"]
        if name in seen:
            raise AuditError(f"duplicate demo scenario: {name}")
        seen[name] = row.get("status")
    if seen != expected:
        raise AuditError(f"incomplete or unexpected Phase 4 demo verdicts: {seen}")
    return len(seen)


def passed_escrow(transcript):
    expected = {"valid": "released", "mutated": "refunded", "unrelated": "refunded", "timeout": "refunded"}
    seen, orders, receipts = set(), set(), set()
    for line in transcript.splitlines():
        if not line.startswith('{"scenario":'):
            continue
        row = json.loads(line)
        name = row["scenario"]
        if name in seen or name not in expected or row.get("status") != expected[name]:
            raise AuditError(f"unexpected escrow outcome: {name}")
        seen.add(name)
        for field, used in (("orderId", orders), ("resolution", receipts)):
            value = row.get(field)
            if not isinstance(value, str) or not re.fullmatch("0x[0-9a-f]{64}", value) or value in used:
                raise AuditError(f"{name}: invalid or reused {field}")
            used.add(value)
        delta = ["-10000", "0", "10000"] if name == "valid" else ["0", "0", "0"]
        if row.get("balanceDelta") != delta:
            raise AuditError(f"{name}: escrow balance mismatch")
        for field in ("approvalGas", "fundingGas", "resolutionGas", "verifierGas"):
            if type(row.get(field)) is not int or row[field] < (0 if field == "verifierGas" else 1):
                raise AuditError(f"{name}: invalid {field}")
        gas = row["verifierGas"]
        if (gas > row["resolutionGas"] or (name == "valid" and gas <= 100_000)
                or (gas > 0) != (name in ("valid", "mutated"))):
            raise AuditError(f"{name}: inconsistent verifier Gas")
    if seen != expected.keys():
        raise AuditError("incomplete escrow demo")
    return len(seen)


def check_suites(phase, temp):
    files = git_paths("ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z")
    packages = {p.parent for p in files if p.name == "package.json" and p.is_file()}
    vitest = set()
    for project in packages:
        scripts = json.loads((project / "package.json").read_text()).get("scripts", {})
        if "vitest" in scripts.get("test", ""):
            vitest.add(project)
    for path in files:
        if re.search(r"\.(?:test|spec)\.[cm]?[jt]sx?$", path.name):
            vitest.add(next(parent for parent in path.parents if parent in packages))
    guardrail = Path("packages/guardrail")
    if phase >= 1 or (guardrail / "package.json").exists():
        vitest.add(guardrail)
    for project in sorted(vitest):
        report = temp / "vitest.xml"
        report.unlink(missing_ok=True)
        minimum_cases = 20 if phase >= 1 and project == guardrail else 1
        run_suite(f"Vitest {project}", ["pnpm", "exec", "vitest", "run", "--allowOnly=false",
                  "--reporter=default", "--reporter=junit", f"--outputFile.junit={report}"],
                  project, report, minimum_cases=minimum_cases)
    if not vitest:
        print("Vitest: no suite present")
    python_tests = any(p.is_relative_to("zkml-service") and (p.match("test_*.py") or p.match("*_test.py")) for p in files)
    if phase >= 2 or python_tests:
        report = temp / "pytest.xml"
        required = (
            "test_native_proof_and_one_byte_mutation",
            "test_verifier_and_calldata_match_the_active_bundle",
        ) if phase >= 2 else ()
        run_suite("pytest", ["uv", "run", "--locked", "python", "-m", "pytest", "-v",
                  f"--junitxml={report}"], "zkml-service", report, required_cases=required)
    else:
        print("pytest: no project suite present (due in Phase 2)")
    forge_tests = any(p.is_relative_to("contracts") and p.suffix == ".sol"
                      and (p.is_relative_to("contracts/test") or p.name.endswith(".t.sol")) for p in files)
    if phase >= 3 or forge_tests:
        required = (
            "testRelayerSettlesAndConservesExactBalances",
            "testOwnerCannotRateOwnAgent",
            "testVerifiedWalletCannotRateOwnAgent",
            "testRealEzklCalldataRecordsSuccessAndCostsOver100kGas",
            "testOneByteMutationIsRejectedByVerifierAndRecordedFalse",
            "testUnchangedProofRejectsChangedPublicInput",
            "testValidatorsHaveSeparateImmutableRecords",
            "testReleaseOnlyAfterBoundHalo2Proof",
            "testMutatedProofRefundsBuyerExactlyOnce",
            "testValidProofForOtherInputsRefundsBeforeVerification",
            "testTimeoutRefundAtExactBoundaryPaysOnlyBuyer",
        ) if phase >= 3 else ()
        run_suite("Forge", ["forge", "test", "--junit"], "contracts", temp / "forge.xml", junit_stdout=True,
                  required_cases=required)
    else:
        print("Forge: no project suite present (due in Phase 3)")

    if phase >= 4:
        print("$ pnpm run demo:local", flush=True)
        start = monotonic()
        demo = subprocess.run(["pnpm", "run", "demo:local"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        print(demo.stdout, end="")
        demo.check_returncode()
        count = passed_demo(demo.stdout)
        print(f"Anvil HTTP E2E: {count} passed, 0 skipped ({monotonic() - start:.3f}s wall)")

    if phase >= 6:
        print("$ pnpm run demo:escrow", flush=True)
        start = monotonic()
        escrow = subprocess.run(["pnpm", "run", "demo:escrow"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        print(escrow.stdout, end="")
        escrow.check_returncode()
        count = passed_escrow(escrow.stdout)
        print(f"Anvil escrow E2E: {count} passed, 0 skipped ({monotonic() - start:.3f}s wall)")
        start = monotonic()
        subprocess.run(["pnpm", "--filter", "@veripay/dashboard", "build"], check=True)
        print(f"Dashboard production build: passed ({monotonic() - start:.3f}s wall)", flush=True)
        report = temp / "dashboard.xml"
        required = (
            "live registry follows an external registration", "local scenarios reject foreign origins and unknown actions",
            "control purchase settles and verifies", "overcharge stops before signing", "changed proof is rejected after settlement",
            "response firewall rejects a paid valid proof", "repeating a rejected provider preserves its denylist",
            "a local inference outage retains the confirmed payment",
            "a local verification outage retains the confirmed payment",
            "a body hash alone leaves settlement unconfirmed",
            "repeated request IDs return the existing decision without a second charge",
            "lost receipts reconcile by nonce without a second payment or review",
            "published charts and downloads match the evidence on desktop and mobile",
            "a disconnected browser disables payment and recovers",
            "local escrow rejects foreign origins and unknown actions",
            "funded escrow survives a prover outage and inspector restart and refunds once",
            "an abrupt buyer exit after funding leaves a recoverable order",
            "escrow CLI reconciles an interrupted purchase across processes without paying twice",
            "proof-conditioned escrow releases on valid proof and refunds on invalid, unrelated and expired orders",
        )
        run_suite("Dashboard Chromium E2E", ["env", f"DASHBOARD_JUNIT={report}", "pnpm", "run", "dashboard:e2e"],
                  ".", report, required_cases=required)
        start = monotonic()
        subprocess.run(["pnpm", "run", "deploy:sepolia", "--rehearse"], check=True)
        print(f"Testnet deployment rehearsal on Anvil: passed ({monotonic() - start:.3f}s wall)", flush=True)

    if phase >= 5:
        destination = Path(os.environ.get("BENCH_RESULTS_DIR", temp / "benchmark-reproduction")).resolve()
        if destination == Path("benchmarks/results").resolve():
            raise AuditError("independent benchmark output must be separate from the checked-in measurements")
        env = dict(os.environ, BENCH_RESULTS_DIR=str(destination))
        for name in ("bench:zkml", "bench:security", "bench:plots"):
            print(f"$ pnpm run {name}", flush=True)
            start = monotonic()
            subprocess.run(["pnpm", "run", name], env=env, check=True)
            print(f"{name}: reproduced ({monotonic() - start:.3f}s wall)", flush=True)
        subprocess.run([sys.executable, "benchmarks/check_results.py", "--compare", str(destination)], check=True)
        research = temp / "phase10-reproduction"
        env = dict(os.environ, PHASE10_DIR=str(research), ECONOMICS_REPEATS="10")
        for task in ("bench:controls", "bench:economics"):
            print(f"$ pnpm run {task}", flush=True)
            subprocess.run(["pnpm", "run", task], env=env, check=True)
        subprocess.run([sys.executable, "benchmarks/phase10.py", "--compare", str(research)], check=True)


def main():
    check_sources()
    check_staged_secrets()
    phase = active_phase()
    check_verifier(phase)
    with TemporaryDirectory() as tmp:
        check_suites(phase, Path(tmp))
    print("Honesty audit: PASS")


if __name__ == "__main__":
    try:
        main()
    except (AuditError, OSError, ValueError, ET.ParseError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Honesty audit: FAIL: {exc}")
