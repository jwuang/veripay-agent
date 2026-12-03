"""EZKL calls and the immutable artifact set selected by the exported verifier."""

import hashlib
import inspect
import json
import math
import os
from pathlib import Path
from time import perf_counter

os.environ.setdefault("RAYON_NUM_THREADS", "4")
import ezkl


SERVICE = Path(__file__).resolve().parents[1]
ARTIFACTS = SERVICE / "artifacts"
VERIFIER = SERVICE.parent / "contracts/src/Halo2Verifier.sol"


async def maybe_await(value):
    return await value if inspect.isawaitable(value) else value


async def run_step(function, **options):
    args = {k: str(v) if isinstance(v, Path) else v for k, v in options.items()}
    result = await maybe_await(function(**args))
    if result is False:
        raise RuntimeError(f"EZKL {function.__name__} failed")
    return result


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def active_bundle(root=ARTIFACTS, verifier=VERIFIER):
    digest = file_digest(verifier)
    bundle = (root / "by-verifier" / digest).resolve(strict=True)
    if file_digest(bundle / "Halo2Verifier.sol") != digest:
        raise ValueError("the artifact set does not match the exported verifier")
    for name in ("manifest.json", "settings.json", "network.compiled", "pk.key", "vk.key", "kzg.srs"):
        if not (bundle / name).is_file():
            raise FileNotFoundError(bundle / name)
    return bundle


def write_json(path, value):
    path.write_text(json.dumps(value, allow_nan=False, separators=(",", ":")))


async def create_proof(bundle, features, work):
    write_json(work / "input.json", {"input_data": [features]})
    await run_step(ezkl.gen_witness, data=work / "input.json", model=bundle / "network.compiled",
                   output=work / "witness.json")
    start = perf_counter()
    await run_step(ezkl.prove, witness=work / "witness.json", model=bundle / "network.compiled",
                   pk_path=bundle / "pk.key", proof_path=work / "proof.json", srs_path=bundle / "kzg.srs")
    return (perf_counter() - start) * 1000


async def verify_file(bundle, proof):
    return await maybe_await(ezkl.verify(str(proof), str(bundle / "settings.json"),
                                         str(bundle / "vk.key"), str(bundle / "kzg.srs"), reduced_srs=False))


async def encode_calldata(proof, output):
    await run_step(ezkl.encode_evm_calldata, proof=proof, calldata=output)
    return output.read_bytes()


async def public_prediction(instances, features, settings):
    """Bind all request inputs and decode the two public circuit logits."""
    if len(instances) != 14 or len(features) != 12:
        raise ValueError("expected twelve public features and two logits")
    input_scale, = settings["model_input_scales"]
    expected = [await maybe_await(ezkl.float_to_felt(x, input_scale, ezkl.PyInputType.F32)) for x in features]
    if instances[:12] != expected:
        raise ValueError("public inputs differ from the requested features")
    scale, = settings["model_output_scales"]
    logits = [await maybe_await(ezkl.felt_to_float(value, scale)) for value in instances[12:]]
    weights = [math.exp(x - max(logits)) for x in logits]
    risk = int(logits[1] > logits[0])
    return {"riskClass": risk, "riskLabel": ("LOW_RISK", "HIGH_RISK")[risk],
            "probabilities": [x / sum(weights) for x in weights]}
