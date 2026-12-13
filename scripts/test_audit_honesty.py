"""Exercise the audit against a disposable Git index and test-report fixtures."""

from contextlib import chdir, redirect_stdout
from io import StringIO
import csv
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from audit_honesty import AuditError, check_sources, check_staged_secrets, check_verifier, git, passed_cases, passed_demo, passed_escrow


EXAMPLE = Path(__file__).resolve().parents[1] / ".env.example"


class HonestyChecks(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(TemporaryDirectory())
        self.enterContext(chdir(temp))
        self.enterContext(redirect_stdout(StringIO()))
        git("init", "-q")

    def test_untracked_production_markers_and_test_fixtures(self):
        source = Path("packages/example/src")
        source.mkdir(parents=True)
        (source / "example.test.ts").write_text("// TODO from a test fixture\n")
        check_sources()
        (source / "example.ts").write_text("// TODO in production\n")
        with self.assertRaisesRegex(AuditError, "example.ts"):
            check_sources()

    def test_index_is_scanned_even_when_working_source_is_clean(self):
        source = Path("src/example.ts")
        source.parent.mkdir()
        source.write_text("return true; // unfinished\n")
        git("add", "--", str(source))
        source.write_text("return value;\n")
        with self.assertRaisesRegex(AuditError, "--cached"):
            check_sources()

    def test_benchmark_randomness(self):
        script = Path("benchmarks/run.ts")
        script.parent.mkdir()
        script.write_text("const elapsed = performance.now();\n")
        check_sources()
        script.write_text("const elapsed = Math.random();\n")
        with self.assertRaisesRegex(AuditError, "benchmarks/run.ts"):
            check_sources()

    def test_environment_file_is_blocked_by_name(self):
        Path(".env").write_text("NETWORK_MODE=local\n")
        git("add", ".env")
        with self.assertRaisesRegex(AuditError, "forbidden staged path"):
            check_staged_secrets()

    def test_staged_key_is_detected_after_working_copy_is_scrubbed(self):
        path = Path("config.ts")
        for statement in ('const privateKey = "{}";', 'privateKeyToAccount("{}");', 'new Wallet("{}");'):
            with self.subTest(statement=statement):
                path.write_text(statement.format("0x" + "a5" * 32) + "\n")
                git("add", str(path))
                path.write_text("export {};\n")
                with self.assertRaisesRegex(AuditError, "staged config.ts:1"):
                    check_staged_secrets()

    def test_only_known_public_anvil_examples_are_allowed(self):
        path = Path(".env.example")
        original = EXAMPLE.read_text()
        path.write_text(original)
        git("add", str(path))
        check_staged_secrets()
        path.write_text(re.sub(r"0x[0-9a-fA-F]{64}", "0x" + "a5" * 32, original, count=1))
        git("add", str(path))
        with self.assertRaisesRegex(AuditError, "value withheld"):
            check_staged_secrets()

    def test_junit_requires_executed_cases_and_zero_failures_or_skips(self):
        path = Path("report.xml")
        path.write_text('<testsuite><testcase name="one"/></testsuite>')
        self.assertEqual(passed_cases(path), 1)
        for content in ("", "<testcase><skipped/></testcase>", "<testcase><failure/></testcase>",
                        "<testcase><error/></testcase>", '<testsuite skipped="1"><testcase/></testsuite>'):
            with self.subTest(content=content), self.assertRaises(AuditError):
                path.write_text(f"<testsuites>{content}</testsuites>")
                passed_cases(path)

    def test_phase_one_minimum_counts_executed_cases(self):
        path = Path("report.xml")
        cases = [f'<testcase name="case-{n}"/>' for n in range(20)]
        path.write_text('<testsuite tests="20">' + "".join(cases[:-1]) + "</testsuite>")
        with self.assertRaisesRegex(AuditError, "at least 20.*found 19"):
            passed_cases(path, minimum_cases=20)
        path.write_text('<testsuite tests="20">' + "".join(cases) + "</testsuite>")
        self.assertEqual(passed_cases(path, minimum_cases=20), 20)

    def test_phase_two_requires_verifier_and_more_than_200_lines(self):
        check_verifier(0)
        with self.assertRaisesRegex(AuditError, "missing Phase 2 verifier"):
            check_verifier(2)
        verifier = Path("contracts/src/Halo2Verifier.sol")
        verifier.parent.mkdir(parents=True)
        verifier.write_bytes(b"\n" * 200)
        with self.assertRaisesRegex(AuditError, "200 lines"):
            check_verifier(2)

    def test_missing_mandatory_forge_case_cannot_be_filtered_out(self):
        path = Path("forge.xml")
        path.write_text('<testsuite><testcase name="testPositive()"/></testsuite>')
        self.assertEqual(passed_cases(path, required_cases=("testPositive",)), 1)
        with self.assertRaisesRegex(AuditError, "missing mandatory test case.*testNegative"):
            passed_cases(path, required_cases=("testPositive", "testNegative"))

    def test_demo_requires_every_scenario_and_both_restart_checks(self):
        rows = [json.dumps({"scenario": name, "status": status}) for name, status in (
            ("happy", "accepted"), ("overcharge", "blocked"), ("fake_proof", "rejected"),
            ("prompt_injection", "rejected"), ("independent_happy", "accepted"), ("low_reputation", "blocked"), ("fake_proof_denylist_retry", "blocked"),
            ("prompt_injection_denylist_retry", "blocked"))]
        self.assertEqual(passed_demo("\n".join(rows)), 8)
        for invalid in [rows[:-1], rows + rows[:1], [r.replace('"rejected"', '"accepted"') for r in rows]]:
            with self.subTest(invalid=invalid), self.assertRaises(AuditError):
                passed_demo("\n".join(invalid))


    def test_escrow_requires_distinct_receipts_bound_proof_and_conservation(self):
        rows = [dict(scenario=name, status="released" if index == 1 else "refunded",
                     orderId=f"0x{index:064x}", resolution=f"0x{10+index:064x}",
                     balanceDelta=["-10000", "0", "10000"] if index == 1 else ["0", "0", "0"],
                     approvalGas=45000, fundingGas=210000, resolutionGas=650000,
                     verifierGas=450000 if index <= 2 else 0)
                for index, name in enumerate(("valid", "mutated", "unrelated", "timeout"), 1)]
        transcript = "\n".join(map(json.dumps, rows))
        self.assertEqual(passed_escrow(transcript), 4)
        with self.assertRaisesRegex(AuditError, "incomplete"):
            passed_escrow(transcript.rsplit("\n", 1)[0])
        for index, field, value in ((0, "verifierGas", 100), (1, "resolution", rows[0]["resolution"]),
                                    (2, "balanceDelta", ["-1", "1", "0"]), (3, "status", "released")):
            changed = rows.copy()
            changed[index] = {**changed[index], field: value}
            with self.subTest(field=field), self.assertRaises(AuditError):
                passed_escrow("\n".join(map(json.dumps, changed)))


class BenchmarkComparison(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        benchmarks = Path(__file__).resolve().parents[1] / "benchmarks"
        self.results = shutil.copytree(benchmarks / "results", Path(directory) / "results")
        self.command = [sys.executable, str(benchmarks / "check_results.py"), "--compare", str(self.results)]

    def test_model_preflight_and_paired_modes_cannot_fall_through_to_cpu_sweep(self):
        runner = Path(__file__).resolve().parents[1] / "benchmarks/run_zkml_bench.py"
        output = self.results.parent / "output"
        for arguments, message in (
            (["--check-models", "--paired-dir", str(output)], "not allowed with argument"),
            (["--devices", "gpu"], "require --paired-dir"),
            (["--paired-dir", str(output), "--repeats", "0"], "--repeats must be positive"),
        ):
            with self.subTest(arguments=arguments):
                result = subprocess.run([sys.executable, str(runner), *arguments], capture_output=True,
                                        text=True, timeout=10, env=dict(os.environ, BENCH_RESULTS_DIR=str(output)))
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(message, result.stderr)
                self.assertFalse(output.exists())

    def test_reports_all_changed_fingerprints_and_rejects_the_run(self):
        subprocess.run(self.command, check=True, capture_output=True)
        path = self.results / "zkml_bench.csv"
        rows = list(csv.DictReader(path.read_text().splitlines()))
        for row, field in [(rows[0], "onnx_sha256"), (rows[-1], "vk_sha256")]:
            digest = row[field]
            row[field] = ("0" if digest[0] != "0" else "1") + digest[1:]
        with path.open("w", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        failed = subprocess.run(self.command, capture_output=True, text=True)
        self.assertNotEqual(failed.returncode, 0)
        for field in ("onnx_sha256", "vk_sha256"):
            self.assertIn(f"{field} (1/{len(rows)})", failed.stderr)

    def test_cpu_latency_summary_must_match_the_individual_purchases(self):
        path = self.results / "security_bench.json"
        report = json.loads(path.read_text())
        report["benignVeriPayLatency"]["proveMeanMs"] += 1
        path.write_text(json.dumps(report))
        failed = subprocess.run(self.command, capture_output=True, text=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("cpu benign latency.proveMeanMs: value differs", failed.stderr)

    def test_matching_circuits_do_not_mask_a_changed_client_outcome(self):
        path = self.results / "security_bench.json"
        report = json.loads(path.read_text())
        report["rows"][0]["guarded"]["reason"] += "_changed"
        path.write_text(json.dumps(report))
        failed = subprocess.run(self.command, capture_output=True, text=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("independent client outcomes differ", failed.stderr)


class PhaseTenEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        benchmarks = Path(__file__).resolve().parents[1] / "benchmarks"
        sys.path.insert(0, str(benchmarks))
        try:
            import phase10
            cls.report = phase10
        finally:
            sys.path.pop(0)

    def test_order_pairs_reject_missing_receipts_changed_inputs_and_false_refunds(self):
        for field, value, message in (
            ("before", ["10000", "0", "0"], "unpaired balances"),
            ("features", [0] * 12, "unexpected input"),
            ("after", ["30000", "0", "10000"], "principal mismatch"),
            ("requestId", "not-an-id", "unpaired or reused"),
        ):
            data = self.report.load(self.report.PUBLISHED / "economics.json")
            data["rows"][3][field] = value
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, message):
                self.report.economics(data)
        data = self.report.load(self.report.PUBLISHED / "economics.json")
        data["rows"][3]["result"]["resolution"] = data["rows"][1]["result"]["resolution"]
        with self.assertRaisesRegex(ValueError, "reused transaction"):
            self.report.economics(data)

    def test_missing_cpu_repeat_is_not_a_complete_experiment(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = self.report.PUBLISHED / "zkml_paired_bench.csv"
            (root / source.name).write_text("\n".join(source.read_text().splitlines()[:-1]))
            with self.assertRaisesRegex(ValueError, "incomplete CPU trial"):
                self.report.cpu_trials(root)

    def test_text_replay_cannot_mask_a_changed_guarded_outcome(self):
        data = self.report.load(self.report.PUBLISHED / "controls.json")
        data["textSignals"][0]["triggers"] = ["role-delimiter"]
        with self.assertRaisesRegex(ValueError, "replay differs"):
            self.report.controls(data, self.report.HERE / "results")


if __name__ == "__main__":
    # A caller may be using a temporary index or running a Git hook.
    for variable in git("rev-parse", "--local-env-vars").decode().splitlines():
        os.environ.pop(variable, None)
    result = unittest.main(exit=False).result
    sys.exit(not result.wasSuccessful() or bool(result.skipped) or result.testsRun == 0)
