import asyncio
from copy import deepcopy
import json
import re
import shutil

import httpx
import numpy as np
import onnx
import pytest
from google.protobuf.message import DecodeError

from app import app
from ezkl_utils import (VERIFIER, active_bundle, create_proof, encode_calldata, ezkl,
                        file_digest, maybe_await, verify_file, write_json)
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
