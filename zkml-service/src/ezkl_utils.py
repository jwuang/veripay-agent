"""EZKL calls and the immutable artifact set selected by the exported verifier."""

import asyncio
from contextlib import asynccontextmanager
import ctypes
from functools import cache
import hashlib
from importlib import import_module
from importlib.metadata import PackageNotFoundError, version
import inspect
import json
import math
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import perf_counter

os.environ.setdefault("RAYON_NUM_THREADS", "4")


SERVICE = Path(__file__).resolve().parents[1]
ARTIFACTS = SERVICE / "artifacts"
VERIFIER = SERVICE.parent / "contracts/src/Halo2Verifier.sol"
ICICLE_LIBS = SERVICE.parent / ".cache" / "icicle-backend" / "lib"

_telemetry_lock = Lock()
_gpu_work_lock = Lock()
_gpu_initialized = False
_cuda_proof_count = 0
_total_cuda_kernels = 0
_last_proof = None


def requested_device():
    device = os.environ.get("VERIPAY_PROVER_DEVICE")
    if device is None:
        return "gpu" if os.environ.get("ENABLE_ICICLE_GPU") == "true" else "cpu"
    if device not in ("cpu", "gpu"):
        raise ValueError("VERIPAY_PROVER_DEVICE must be cpu or gpu")
    return device


@cache
def _preload_icicle(directory):
    device_lib = directory / "libicicle_device.so"
    # The curve libraries depend on the field libraries, which depend on the hash library.
    paths = [device_lib]
    for pattern in ("libicicle_hash.so", "libicicle_field_*.so", "libicicle_curve_*.so", "libicicle_*.so"):
        paths.extend(sorted(directory.glob(pattern)))
    return tuple(ctypes.CDLL(str(path), mode=ctypes.RTLD_GLOBAL) for path in dict.fromkeys(paths))


def _load_ezkl(device=None):
    device = requested_device() if device is None else device
    directory = Path(os.environ.get("ICICLE_FRONTEND_LIB_DIR", ICICLE_LIBS)).resolve()
    if device == "gpu":
        _preload_icicle(directory)
    else:
        try:
            return import_module("ezkl")
        except ImportError as exc:
            if "libicicle_" not in str(exc):
                raise
            _preload_icicle(directory)
    return import_module("ezkl")


def __getattr__(name):
    if name == "ezkl":
        return _load_ezkl()
    raise AttributeError(name)


def ensure_prover_device(device=None):
    global _gpu_initialized
    device = requested_device() if device is None else device
    if device == "cpu":
        return "CPU"
    if device != "gpu":
        raise ValueError("Prover device must be cpu or gpu")
    if os.environ.get("ENABLE_ICICLE_GPU") != "true":
        raise RuntimeError("GPU proving requires ENABLE_ICICLE_GPU=true")
    try:
        backend = os.environ.get("ICICLE_BACKEND_INSTALL_DIR")
        if not backend or not Path(backend).is_dir():
            raise RuntimeError("ICICLE_BACKEND_INSTALL_DIR must point to an existing directory")
        library = _load_ezkl("gpu")
        if not hasattr(library, "init_gpu_device"):
            raise RuntimeError("The installed EZKL wheel does not expose init_gpu_device")
        initialized = library.init_gpu_device()
        if initialized != "CUDA":
            raise RuntimeError(f"EZKL initialized {initialized!r}, expected CUDA")
        active = library.active_device()
        if active != "CUDA":
            raise RuntimeError(f"EZKL active device is {active!r}, expected CUDA")
    except Exception as exc:
        raise RuntimeError(f"Could not initialize the GPU prover: {exc}") from exc
    with _telemetry_lock:
        _gpu_initialized = True
    return active


def last_proof_telemetry():
    with _telemetry_lock:
        return None if _last_proof is None else _last_proof.copy()


def prover_status():
    device = requested_device()
    try:
        ezkl_version = version("ezkl")
    except PackageNotFoundError:
        ezkl_version = None
    with _telemetry_lock:
        active = "CPU" if device == "cpu" else ("CUDA" if _gpu_initialized else None)
        return {
            "device": device,
            "activeDevice": active,
            "ezklVersion": ezkl_version,
            "cudaProofCount": _cuda_proof_count,
            "totalCudaKernels": _total_cuda_kernels,
            "lastProof": None if _last_proof is None else _last_proof.copy(),
        }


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


@asynccontextmanager
async def _gpu_work_slot():
    # Profiling is process-wide and requests can run on different event loops.
    while not _gpu_work_lock.acquire(blocking=False):
        await asyncio.sleep(0.01)
    try:
        yield
    finally:
        _gpu_work_lock.release()


async def create_proof(bundle, features, work):
    device = requested_device()
    if device == "gpu":
        async with _gpu_work_slot():
            return await _create_proof(bundle, features, work, device)
    return await _create_proof(bundle, features, work, device)


async def _timed_prove(prove, options):
    start = perf_counter()
    await run_step(prove, **options)
    return (perf_counter() - start) * 1000


async def _create_proof(bundle, features, work, device):
    global _last_proof, _cuda_proof_count, _total_cuda_kernels
    active = ensure_prover_device(device)
    ezkl = _load_ezkl(device)
    write_json(work / "input.json", {"input_data": [features]})
    await run_step(ezkl.gen_witness, data=work / "input.json", model=bundle / "network.compiled",
                   output=work / "witness.json")
    options = dict(witness=work / "witness.json", model=bundle / "network.compiled",
                   pk_path=bundle / "pk.key", proof_path=work / "proof.json", srs_path=bundle / "kzg.srs")
    telemetry = {
        "device": device,
        "active_device": active,
        "cuda_kernel_count": 0,
        "cuda_kernel_ms": 0.0,
        "vram_peak_used_mb": None,
        "vram_peak_delta_mb": None,
        "trace_path": None,
    }
    if device == "gpu":
        from cuda_profiler import trace_cuda_window

        directory = os.environ.get("VERIPAY_CUDA_TRACE_DIR")
        if directory:
            Path(directory).mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=directory or None, prefix="veripay-cuda-", suffix=".json", delete=False) as file:
            trace_path = Path(file.name).resolve()
        try:
            with trace_cuda_window(trace_path) as trace:
                elapsed = await _timed_prove(ezkl.prove, options)
            if trace["kernel_count"] <= 0:
                raise RuntimeError("GPU proving recorded no CUDA kernels")
            telemetry.update(
                cuda_kernel_count=trace["kernel_count"],
                cuda_kernel_ms=trace["total_kernel_ms"],
                vram_peak_used_mb=trace["vram_peak_used_mb"],
                vram_peak_delta_mb=trace["vram_peak_delta_mb"],
                trace_path=str(trace_path),
            )
        except BaseException:
            trace_path.unlink(missing_ok=True)
            raise
    elif hasattr(ezkl, "init_gpu_device"):
        # The CUDA-capable binding also reads this flag inside its native prover.
        async with _gpu_work_slot():
            enable_icicle = os.environ.pop("ENABLE_ICICLE_GPU", None)
            try:
                elapsed = await _timed_prove(ezkl.prove, options)
            finally:
                if enable_icicle is not None:
                    os.environ["ENABLE_ICICLE_GPU"] = enable_icicle
    else:
        elapsed = await _timed_prove(ezkl.prove, options)
    telemetry["proving_ms"] = elapsed
    with _telemetry_lock:
        _last_proof = telemetry
        if device == "gpu":
            _cuda_proof_count += 1
            _total_cuda_kernels += telemetry["cuda_kernel_count"]
    return elapsed


async def verify_file(bundle, proof):
    device = requested_device()
    ezkl = _load_ezkl(device)
    args = (str(proof), str(bundle / "settings.json"), str(bundle / "vk.key"), str(bundle / "kzg.srs"))
    if device == "gpu":
        async with _gpu_work_slot():
            return await maybe_await(ezkl.verify(*args, reduced_srs=False))
    return await maybe_await(ezkl.verify(*args, reduced_srs=False))


async def encode_calldata(proof, output):
    ezkl = _load_ezkl()
    await run_step(ezkl.encode_evm_calldata, proof=proof, calldata=output)
    return output.read_bytes()


async def public_prediction(instances, features, settings):
    """Bind all request inputs and decode the two public circuit logits."""
    ezkl = _load_ezkl()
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
