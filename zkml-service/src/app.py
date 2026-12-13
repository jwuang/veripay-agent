"""Internal inference and verification API for the fixed-weight credit-risk circuit."""

import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from ezkl_utils import (active_bundle, create_proof, encode_calldata, file_digest,
                        prover_status, public_prediction, verify_file, write_json)


class WireModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


UnitFloat = Annotated[float, Field(ge=0, le=1)]
Features = Annotated[list[UnitFloat], Field(min_length=12, max_length=12)]
HexData = Annotated[str, Field(pattern=r"^0x([0-9a-fA-F]{2})+$", max_length=131074)]
FieldHex = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class InferenceRequest(WireModel):
    features: Features
    tamper_proof: bool = False


class Prediction(WireModel):
    riskClass: int = Field(ge=0, le=1)
    riskLabel: Literal["LOW_RISK", "HIGH_RISK"]
    probabilities: list[UnitFloat] = Field(min_length=2, max_length=2)


class ZkProof(WireModel):
    modelCommitment: str = Field(pattern=r"^0x[0-9a-fA-F]{64}$")
    proofHex: HexData
    calldataHex: HexData
    publicInstances: list[FieldHex] = Field(min_length=14, max_length=14)
    provingTimeMs: float = Field(ge=0)


class InferenceResult(WireModel):
    prediction: Prediction
    zk: ZkProof


class VerificationRequest(InferenceResult):
    features: Features


app = FastAPI(title="VeriPay zkML")


@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    # Returning the raw rejected input can itself fail JSON encoding for non-finite numbers.
    return JSONResponse({"detail": [{"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]}, status_code=422)


def current_bundle():
    try:
        return active_bundle()
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "Run the model export and EZKL setup before serving requests") from exc


@app.get("/health")
def health():
    bundle = current_bundle()
    return {"status": "ok", "modelCommitment": "0x" + file_digest(bundle / "Halo2Verifier.sol")}


@app.get("/prover-status")
def get_prover_status():
    return prover_status()


async def infer(bundle, request, work):
    elapsed = await create_proof(bundle, request.features, work)
    path = work / "proof.json"
    if await verify_file(bundle, path) is not True:
        raise RuntimeError("Generated proof failed verification")
    snark = json.loads(path.read_text())
    if request.tamper_proof:
        snark["proof"][-1] ^= 1
        write_json(path, {"instances": snark["instances"], "proof": snark["proof"]})
    instances, = snark["instances"]
    prediction = await public_prediction(instances, request.features, json.loads((bundle / "settings.json").read_text()))
    calldata = await encode_calldata(path, work / "calldata.bin")
    return {"prediction": prediction, "zk": {
        "modelCommitment": "0x" + file_digest(bundle / "Halo2Verifier.sol"),
        "proofHex": "0x" + bytes(snark["proof"]).hex(), "calldataHex": "0x" + calldata.hex(),
        "publicInstances": instances, "provingTimeMs": elapsed,
    }}


@app.post("/infer-and-prove", response_model=InferenceResult)
def infer_and_prove(request: InferenceRequest):
    bundle = current_bundle()
    with TemporaryDirectory() as tmp:
        return asyncio.run(infer(bundle, request, Path(tmp)))


async def verify_result(bundle, request, work):
    zk = request.zk
    if zk.modelCommitment.lower() != "0x" + file_digest(bundle / "Halo2Verifier.sol"):
        return False
    manifest = json.loads((bundle / "manifest.json").read_text())
    if len(zk.proofHex) != 2 + 2 * manifest["proofBytes"] or len(zk.calldataHex) != 2 + 2 * manifest["calldataBytes"]:
        return False
    path = work / "proof.json"
    write_json(path, {"instances": [zk.publicInstances], "proof": list(bytes.fromhex(zk.proofHex[2:]))})
    try:
        if await verify_file(bundle, path) is not True:
            return False
        prediction = await public_prediction(zk.publicInstances, request.features,
                                             json.loads((bundle / "settings.json").read_text()))
    except (ValueError, RuntimeError):
        return False
    calldata = await encode_calldata(path, work / "calldata.bin")
    return prediction == request.prediction.model_dump() and calldata == bytes.fromhex(zk.calldataHex[2:])


@app.post("/verify")
def verify(request: VerificationRequest):
    bundle = current_bundle()
    with TemporaryDirectory() as tmp:
        return {"verified": asyncio.run(verify_result(bundle, request, Path(tmp)))}
