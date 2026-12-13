import asyncio
from contextlib import contextmanager
from copy import deepcopy
import csv
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import re
import shutil
import sys
from types import SimpleNamespace

import httpx
import numpy as np
import onnx
import pytest
from google.protobuf.message import DecodeError

from app import app
from ezkl_utils import (VERIFIER, active_bundle, create_proof, encode_calldata, ezkl,
                        ensure_prover_device, file_digest, last_proof_telemetry, maybe_await,
                        requested_device, verify_file, write_json)
from model import FEATURES, wallet_dataset
from setup_ezkl import order_range_tables, setup


FEATURE_VECTOR = [0.42, 0.85, 0.12, 0.0, 0.67, 0.31, 0.90, 0.15, 0.05, 0.44, 0.23, 0.78]


def request(method, path, **options):
    async def send():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            return await client.request(method, path, **options)
    return asyncio.run(send())


@pytest.fixture(scope="module")
def bundle():
    return active_bundle()


@pytest.fixture(scope="module")
def claim():
    response = request("POST", "/infer-and-prove", json={"features": FEATURE_VECTOR})
    assert response.status_code == 200, response.text
    return {"features": FEATURE_VECTOR, **response.json()}


def test_generator_and_export(bundle):
    features, labels = wallet_dataset(128)
    features_again, labels_again = wallet_dataset(128)
    np.testing.assert_array_equal(features, features_again)
    np.testing.assert_array_equal(labels, labels_again)
    assert features.shape == (128, 12) and np.all((features >= 0) & (features <= 1))
    assert set(labels) == {0, 1}
    graph = onnx.load(bundle / "network.onnx")
    onnx.checker.check_model(graph)
    assert graph.opset_import[0].version == 10
    assert [d.dim_value for d in graph.graph.input[0].type.tensor_type.shape.dim] == [1, 12]
    assert json.loads(next(p.value for p in graph.metadata_props if p.key == "feature_order")) == list(FEATURES)
    assert [n.op_type for n in graph.graph.node] == ["Gemm", "Relu", "Gemm", "Relu", "Gemm"]


def test_range_table_order_preserves_every_calibrated_constraint(bundle, tmp_path):
    original = json.loads((bundle / "settings.json").read_text())
    ranges = original["required_range_checks"]
    assert len(ranges) > 1
    expected = {**original, "required_range_checks": sorted(ranges)}
    path = tmp_path / "settings.json"
    for order in (sorted(ranges), sorted(ranges, reverse=True)):
        write_json(path, {**original, "required_range_checks": order})
        assert order_range_tables(path) == expected
        assert json.loads(path.read_text()) == expected


def test_cpu_prover_status(monkeypatch):
    monkeypatch.setenv("VERIPAY_PROVER_DEVICE", "cpu")
    monkeypatch.setenv("ENABLE_ICICLE_GPU", "true")
    assert requested_device() == "cpu"
    assert ensure_prover_device() == "CPU"
    response = request("GET", "/prover-status")
    assert response.status_code == 200
    assert response.json() == {
        "device": "cpu",
        "activeDevice": "CPU",
        "ezklVersion": ezkl.__version__,
        "cudaProofCount": 0,
        "totalCudaKernels": 0,
        "lastProof": last_proof_telemetry(),
    }
    assert "cuda_profiler" not in sys.modules


def test_gpu_requires_enable_flag_and_backend(monkeypatch, tmp_path):
    monkeypatch.delenv("ENABLE_ICICLE_GPU", raising=False)
    monkeypatch.setenv("VERIPAY_PROVER_DEVICE", "gpu")
    assert requested_device() == "gpu"
    with pytest.raises(RuntimeError, match="ENABLE_ICICLE_GPU=true"):
        ensure_prover_device("gpu")
    with pytest.raises(RuntimeError, match="ENABLE_ICICLE_GPU=true"):
        asyncio.run(create_proof(tmp_path, FEATURE_VECTOR, tmp_path))
    monkeypatch.setenv("ENABLE_ICICLE_GPU", "true")
    monkeypatch.setenv("ICICLE_BACKEND_INSTALL_DIR", str(tmp_path / "missing"))
    with pytest.raises(RuntimeError, match="ICICLE_BACKEND_INSTALL_DIR"):
        ensure_prover_device()
    assert "cuda_profiler" not in sys.modules


def test_invalid_prover_device(monkeypatch):
    monkeypatch.setenv("VERIPAY_PROVER_DEVICE", "cuda")
    with pytest.raises(ValueError, match="must be cpu or gpu"):
        requested_device()


@pytest.mark.parametrize(("wheel", "error"), [
    (SimpleNamespace(), "does not expose init_gpu_device"),
    (SimpleNamespace(init_gpu_device=lambda: "CUDA", active_device=lambda: "CPU"), "expected CUDA"),
])
def test_gpu_requires_cuda_wheel(monkeypatch, tmp_path, wheel, error):
    monkeypatch.setenv("VERIPAY_PROVER_DEVICE", "gpu")
    monkeypatch.setenv("ENABLE_ICICLE_GPU", "true")
    monkeypatch.setenv("ICICLE_BACKEND_INSTALL_DIR", str(tmp_path))
    monkeypatch.setattr("ezkl_utils._load_ezkl", lambda device: wheel)
    with pytest.raises(RuntimeError, match=error):
        ensure_prover_device()


def test_gpu_proof_requires_kernel_activity_and_records_telemetry(monkeypatch, tmp_path):
    monkeypatch.setenv("VERIPAY_PROVER_DEVICE", "gpu")
    monkeypatch.setenv("ENABLE_ICICLE_GPU", "true")
    monkeypatch.setenv("ICICLE_BACKEND_INSTALL_DIR", str(tmp_path))
    monkeypatch.setenv("VERIPAY_CUDA_TRACE_DIR", str(tmp_path / "traces"))
    before = request("GET", "/prover-status").json()
    for name, value in (("_last_proof", before["lastProof"]), ("_gpu_initialized", False),
                        ("_cuda_proof_count", before["cudaProofCount"]),
                        ("_total_cuda_kernels", before["totalCudaKernels"])):
        monkeypatch.setattr(f"ezkl_utils.{name}", value)
    tracing = False
    kernel_count = 0

    def prove(**options):
        assert tracing

    @contextmanager
    def trace_window(path):
        nonlocal tracing
        trace = {}
        tracing = True
        yield trace
        tracing = False
        trace.update(kernel_count=kernel_count, total_kernel_ms=3.5, vram_peak_used_mb=420.0,
                     vram_peak_delta_mb=27.0)
        write_json(path, trace)

    library = SimpleNamespace(init_gpu_device=lambda: "CUDA", active_device=lambda: "CUDA",
                              gen_witness=lambda **options: None, prove=prove)
    monkeypatch.setattr("ezkl_utils._load_ezkl", lambda device: library)
    monkeypatch.setitem(sys.modules, "cuda_profiler", SimpleNamespace(trace_cuda_window=trace_window))
    with pytest.raises(RuntimeError, match="no CUDA kernels"):
        asyncio.run(create_proof(tmp_path, FEATURE_VECTOR, tmp_path))
    assert request("GET", "/prover-status").json()["cudaProofCount"] == before["cudaProofCount"]
    assert not list((tmp_path / "traces").iterdir())

    kernel_count = 2
    elapsed = asyncio.run(create_proof(tmp_path, FEATURE_VECTOR, tmp_path))
    telemetry = last_proof_telemetry()
    assert telemetry["device"] == "gpu" and telemetry["active_device"] == "CUDA"
    assert telemetry["cuda_kernel_count"] == 2 and telemetry["cuda_kernel_ms"] == 3.5
    assert telemetry["vram_peak_used_mb"] == 420.0 and telemetry["vram_peak_delta_mb"] == 27.0
    assert telemetry["proving_ms"] == elapsed
    path = Path(telemetry["trace_path"])
    assert path.parent == tmp_path / "traces" and json.loads(path.read_text())["kernel_count"] == 2
    status = request("GET", "/prover-status").json()
    assert status["activeDevice"] == "CUDA" and status["lastProof"] == telemetry
    assert status["cudaProofCount"] == before["cudaProofCount"] + 1
    assert status["totalCudaKernels"] == before["totalCudaKernels"] + 2


@pytest.fixture(scope="module")
def benchmark_validator():
    path = Path(__file__).resolve().parents[2] / "benchmarks/check_results.py"
    spec = spec_from_file_location("benchmark_validator", path)
    validator = module_from_spec(spec)
    spec.loader.exec_module(validator)
    return validator


def write_paired_trials(directory, rows):
    with (directory / "zkml_paired_bench.csv").open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)


@pytest.fixture
def paired_trial_rows(benchmark_validator, tmp_path):
    validator = benchmark_validator
    references = validator.reference_configs()
    rows = []
    samples = validator.SAMPLES
    schedule = [("cold", 0, samples[0]),
                *(("warm", repeat, index) for repeat in range(1, 6) for index in samples)]
    (tmp_path / "profiler").mkdir()
    for (model, target), reference in references.items():
        digests = {field: reference[field] for field in validator.DIGESTS}
        for field in ("onnx_sha256", "vk_sha256", "verifier_sha256"):
            digests[field] = sha256(bytes.fromhex(reference[field])).hexdigest()
            assert digests[field] != reference[field]
        for device in validator.PAIRED_DEVICES:
            for phase, repeat, index in schedule:
                trial_id = len(rows) + 1
                row = {
                    **digests, "model": model, "target": target, "device": device, "phase": phase,
                    "repeat": repeat, "test_index": index, **dict.fromkeys(validator.VERDICTS, True),
                    "proof_bytes": reference["proof_bytes"], "calldata_bytes": reference["calldata_bytes"],
                    "prove_ms": 12, "peak_rss_mb": 64, "estimate_gas": 550000, "receipt_gas": 548000,
                    "verify_tx": f"0x{trial_id:064x}", "active_device": "CPU", "cuda_kernel_count": 0,
                    "cuda_kernel_ms": 0, "peak_vram_mb": 0, "vram_peak_delta_mb": 0, "profiler_trace": "",
                }
                if device == "gpu":
                    trace = f"profiler/{trial_id}.json"
                    row.update(active_device="CUDA", cuda_kernel_count=1, cuda_kernel_ms=0.00002,
                               peak_vram_mb=100, vram_peak_delta_mb=5, profiler_trace=trace)
                    write_json(tmp_path / trace, {"pid": 42, "window_start_ns": 100, "window_end_ns": 200,
                               "kernel_count": 1, "kernels": [{"start_ns": 150, "end_ns": 170}],
                               "total_kernel_ms": 0.00002, "vram_peak_used_mb": 100, "vram_peak_delta_mb": 5})
                rows.append(row)
    return rows


def test_paired_validator_accepts_same_host_digests(benchmark_validator, tmp_path, paired_trial_rows):
    write_paired_trials(tmp_path, paired_trial_rows)
    assert len(benchmark_validator.paired_zk_trials(tmp_path)) == len(paired_trial_rows)


@pytest.mark.parametrize("field", ["onnx_sha256", "vk_sha256", "verifier_sha256"])
def test_paired_validator_rejects_cpu_gpu_digest_mismatch(benchmark_validator, tmp_path, paired_trial_rows, field):
    references = benchmark_validator.reference_configs()
    for row in paired_trial_rows:
        if (row["model"], row["target"], row["device"]) == ("Small", "resources", "gpu"):
            row[field] = references["Small", "resources"][field]
    write_paired_trials(tmp_path, paired_trial_rows)
    with pytest.raises(ValueError, match=f"{field} differs across paired trials"):
        benchmark_validator.paired_zk_trials(tmp_path)


def test_paired_validator_rejects_different_onnx_across_targets(benchmark_validator, tmp_path, paired_trial_rows):
    reference = benchmark_validator.reference_configs()["Small", "accuracy"]
    for row in paired_trial_rows:
        if (row["model"], row["target"]) == ("Small", "accuracy"):
            row["onnx_sha256"] = reference["onnx_sha256"]
    write_paired_trials(tmp_path, paired_trial_rows)
    with pytest.raises(ValueError, match="Small: onnx_sha256 differs across calibration targets"):
        benchmark_validator.paired_zk_trials(tmp_path)


@pytest.mark.parametrize(("overrides", "kernel_end", "error"), [
    ({"cuda_kernel_count": 0}, 170, "cuda_kernel_count"),
    ({"active_device": "CPU"}, 170, "active_device"),
    ({}, 201, "outside profiler window"),
])
def test_paired_validator_rejects_invalid_gpu_trials(benchmark_validator, tmp_path, overrides, kernel_end, error):
    reference = benchmark_validator.reference_configs()["Small", "resources"]
    row = {**reference, "model": "Small", "target": "resources", "device": "gpu", "phase": "cold",
           "repeat": 0, "test_index": 4537, "native_valid": True, "native_tamper_rejected": True,
           "onchain_valid": True, "onchain_tamper_rejected": True, "prove_ms": 12, "peak_rss_mb": 64,
           "estimate_gas": 550000, "receipt_gas": 548000, "verify_tx": "0x" + "a" * 64,
           "active_device": "CUDA", "cuda_kernel_count": 1, "cuda_kernel_ms": 0.00002,
           "peak_vram_mb": 100, "vram_peak_delta_mb": 5, "profiler_trace": "profiler/trial.json", **overrides}
    write_paired_trials(tmp_path, [row])
    (tmp_path / "profiler").mkdir()
    write_json(tmp_path / row["profiler_trace"], {"pid": 42, "window_start_ns": 100, "window_end_ns": 200,
               "kernel_count": 1, "kernels": [{"start_ns": 150, "end_ns": kernel_end}],
               "total_kernel_ms": 0.00002, "vram_peak_used_mb": 100, "vram_peak_delta_mb": 5})
    with pytest.raises(ValueError, match=error):
        benchmark_validator.paired_zk_trials(tmp_path)


def test_verifier_and_calldata_match_the_active_bundle(bundle, tmp_path):
    assert VERIFIER.read_bytes() == (bundle / "Halo2Verifier.sol").read_bytes()
    assert len(VERIFIER.read_bytes().splitlines()) > 200
    manifest = json.loads((bundle / "manifest.json").read_text())
    assert manifest["modelCommitment"] == "0x" + file_digest(VERIFIER)
    assert manifest["onnxSha256"] == file_digest(bundle / "network.onnx")
    assert manifest["logrows"] <= 15 and manifest["publicInstances"] == 14
    assert manifest["verified"] is True
    encoded = asyncio.run(encode_calldata(bundle / "proof.json", tmp_path / "official.bin"))
    assert encoded == (bundle / "calldata.bin").read_bytes() == bytes.fromhex((bundle / "calldata.hex").read_text()[2:])


def test_native_proof_and_one_byte_mutation(bundle, tmp_path):
    # create_proof calls gen_witness and prove anew for this input on every run.
    proving_ms = asyncio.run(create_proof(bundle, FEATURE_VECTOR, tmp_path))
    telemetry = last_proof_telemetry()
    assert telemetry["active_device"] == "CPU" and telemetry["proving_ms"] == proving_ms
    assert telemetry["cuda_kernel_count"] == 0 and telemetry["trace_path"] is None
    path = tmp_path / "proof.json"
    assert asyncio.run(verify_file(bundle, path)) is True
    raw = path.read_bytes()
    # Only the final decimal digit of the last proof octet changes, even in the JSON on disk.
    last_byte = re.search(rb'"proof"\s*:\s*\[(?:\s*\d+\s*,)*\s*(\d+)(?=\s*\])', raw)
    start, end = last_byte.span(1)
    changed = raw[:start] + str(int(last_byte[1]) ^ 1).encode() + raw[end:]
    assert len(raw) == len(changed) and sum(a != b for a, b in zip(raw, changed)) == 1
    original_proof, changed_proof = json.loads(raw), json.loads(changed)
    assert original_proof["instances"] == changed_proof["instances"]
    assert sum(a != b for a, b in zip(original_proof["proof"], changed_proof["proof"])) == 1
    path.write_bytes(changed)
    try:
        rejected = asyncio.run(verify_file(bundle, path)) is False
    except (RuntimeError, ValueError) as exc:
        rejected = True
        print(f"EZKL rejection: {exc}")
    assert rejected
    print(f"native valid=True, changed JSON bytes=1, changed proof bytes=1, rejected={rejected}, prove={proving_ms:.1f} ms")


def test_http_health_and_verified_prediction(bundle, claim, tmp_path):
    health = request("GET", "/health")
    assert health.status_code == 200 and health.json() == {"status": "ok", "modelCommitment": claim["zk"]["modelCommitment"]}
    verified = request("POST", "/verify", json=claim)
    assert verified.status_code == 200 and verified.json() == {"verified": True}
    prediction, zk = claim["prediction"], claim["zk"]
    assert zk["provingTimeMs"] > 0 and len(zk["publicInstances"]) == 14
    settings = json.loads((bundle / "settings.json").read_text())
    logits = np.array([asyncio.run(maybe_await(ezkl.felt_to_float(x, settings["model_output_scales"][0])))
                       for x in zk["publicInstances"][-2:]])
    weights = np.exp(logits - np.max(logits))
    np.testing.assert_allclose(prediction["probabilities"], weights / weights.sum(), atol=1e-12)
    assert prediction["riskClass"] == logits.argmax()
    path = tmp_path / "wire-proof.json"
    write_json(path, {"instances": [zk["publicInstances"]], "proof": list(bytes.fromhex(zk["proofHex"][2:]))})
    assert bytes.fromhex(zk["calldataHex"][2:]) == asyncio.run(encode_calldata(path, tmp_path / "calldata.bin"))


def test_http_tamper_flag():
    result = request("POST", "/infer-and-prove", json={"features": FEATURE_VECTOR, "tamper_proof": True})
    assert result.status_code == 200, result.text
    verified = request("POST", "/verify", json={"features": FEATURE_VECTOR, **result.json()})
    assert verified.status_code == 200 and verified.json() == {"verified": False}


def test_quantized_input_binding(bundle, claim):
    scale, = json.loads((bundle / "settings.json").read_text())["model_input_scales"]
    center = asyncio.run(maybe_await(ezkl.felt_to_float(claim["zk"]["publicInstances"][0], scale)))
    assert center != claim["features"][0]
    for value, expected in [(center, True), (center + 2 ** -scale, False)]:
        features = [value, *claim["features"][1:]]
        response = request("POST", "/verify", json={**claim, "features": features})
        assert response.status_code == 200 and response.json() == {"verified": expected}
        print(f"same proof, feature[0]={value}, verified={expected}")


@pytest.mark.parametrize(("features", "label"), [
    ([1, 1, 0, 0, 0, 0, 1, 1, 0, 1, 1, 1], "LOW_RISK"),
    ([0, 0, 1, 1, 1, 1, 0, 0, 1, 0, 0, 0], "HIGH_RISK"),
])
def test_normalized_boundaries_prove_both_risk_classes(features, label):
    result = request("POST", "/infer-and-prove", json={"features": features})
    assert result.status_code == 200 and result.json()["prediction"]["riskLabel"] == label
    verified = request("POST", "/verify", json={"features": features, **result.json()})
    assert verified.status_code == 200 and verified.json() == {"verified": True}


@pytest.mark.parametrize("field", ["features", "prediction", "probabilities", "modelCommitment", "calldataHex", "publicInstances"])
def test_mismatched_claim(claim, field):
    altered = deepcopy(claim)
    if field == "features":
        altered["features"][0] = 1.0
    elif field == "prediction":
        risk = 1 - altered["prediction"]["riskClass"]
        altered["prediction"].update(riskClass=risk, riskLabel=("LOW_RISK", "HIGH_RISK")[risk])
    elif field == "probabilities":
        altered["prediction"]["probabilities"] = [0.5, 0.5]
    elif field == "publicInstances":
        last = bytearray.fromhex(altered["zk"][field][-1])
        last[0] ^= 1
        altered["zk"][field][-1] = last.hex()
    else:
        data = bytearray.fromhex(altered["zk"][field][2:])
        data[-1] ^= 1
        altered["zk"][field] = "0x" + data.hex()
    verified = request("POST", "/verify", json=altered)
    assert verified.status_code == 200 and verified.json() == {"verified": False}
    print(f"changed {field}: verified={verified.json()['verified']}")


@pytest.mark.parametrize("features", [[0.5] * 11, [0.5] * 13, [-0.1] * 12, [1.01] * 12, [True] * 12, ["0.5"] * 12])
def test_invalid_features(features):
    assert request("POST", "/infer-and-prove", json={"features": features}).status_code == 422


def test_out_of_range_json_exponent():
    body = '{"features":[' + ",".join(["1e999"] * 12) + ']}'
    assert request("POST", "/infer-and-prove", content=body, headers={"content-type": "application/json"}).status_code == 422


def test_missing_artifacts_report_unavailable(tmp_path, monkeypatch):
    monkeypatch.setattr("app.active_bundle", lambda: active_bundle(tmp_path, tmp_path / "unbuilt.sol"))
    assert request("GET", "/health").status_code == 503
    assert request("POST", "/infer-and-prove", json={"features": FEATURE_VECTOR}).status_code == 503


def test_failed_rebuild_preserves_served_generation(bundle, tmp_path):
    root = tmp_path / "artifacts"
    root.mkdir()
    verifier = tmp_path / "contracts" / "Halo2Verifier.sol"
    verifier.parent.mkdir()
    shutil.copyfile(VERIFIER, verifier)
    index = root / "by-verifier"
    index.mkdir()
    (index / file_digest(verifier)).symlink_to(bundle)
    (root / "network.onnx").write_bytes(b"invalid ONNX")
    with pytest.raises(DecodeError):
        asyncio.run(setup(root, verifier))
    assert active_bundle(root, verifier) == bundle and not list(root.glob("setup-*"))
