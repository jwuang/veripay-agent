"""Build, prove and verify a fresh model artifact set before making it visible."""

import asyncio
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from time import perf_counter

import onnx

from ezkl_utils import (ARTIFACTS, VERIFIER, create_proof, encode_calldata, ezkl, file_digest,
                        public_prediction, run_step, verify_file, write_json)


async def public_srs(stage, root, logrows):
    cache = root / "srs"
    cache.mkdir(exist_ok=True)
    cached = cache / f"kzg{logrows}.srs"
    target = stage / "kzg.srs"
    used_cache = cached.is_file()
    if used_cache:
        os.link(cached, target)
    # get_srs checks EZKL's ceremony digest even on a cache hit.
    options = {"settings_path": stage / "settings.json", "srs_path": target}
    try:
        await run_step(ezkl.get_srs, **options)
    except RuntimeError:
        if not used_cache or target.exists():
            raise
        # EZKL removes a file that failed its hash check. Replace the cached copy only after validation.
        await run_step(ezkl.get_srs, **options)
        used_cache = False
    if not used_cache:
        link = stage.parent / "verified-srs"
        os.link(target, link)
        os.replace(link, cached)


def publish(stage, root, verifier):
    """Publish an entire set by one verifier identity, including on repeated builds."""
    digest = file_digest(stage / "Halo2Verifier.sol")
    index = root / "by-verifier"
    index.mkdir(exist_ok=True)
    generations = root / "generations"
    generations.mkdir(exist_ok=True)
    ready = generations / stage.parent.name
    verifier.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=verifier.parent) as tmp:
        export = Path(tmp) / verifier.name
        shutil.copyfile(stage / "Halo2Verifier.sol", export)
        stage.rename(ready)
        link = stage.parent / "link"
        link.symlink_to(os.path.relpath(ready, index))
        os.replace(link, index / digest)
        # Readers snapshot the contract digest, then resolve the immutable generation once.
        os.replace(export, verifier)
    return ready


def order_range_tables(settings):
    config = json.loads(settings.read_text())
    # EZKL can enumerate the same intervals in either order. Table allocation changes the VK.
    config["required_range_checks"].sort()
    write_json(settings, config)
    return config


async def setup(root=ARTIFACTS, verifier=VERIFIER, *, target="resources", scales=(8,)):
    solc_dir = VERIFIER.parents[2] / ".tools/solc"
    if solc_dir.joinpath("solc").is_file():
        os.environ["PATH"] = str(solc_dir) + os.pathsep + os.environ["PATH"]
    if not shutil.which("solc"):
        raise RuntimeError("Install solc as described in docs/DEVELOPER_GUIDE.md#verify-phase-2")
    start = perf_counter()
    with TemporaryDirectory(prefix="setup-", dir=root) as tmp:
        stage = Path(tmp) / "bundle"
        stage.mkdir()
        graph = stage / "network.onnx"
        shutil.copyfile(root / "network.onnx", graph)
        props = {p.key: p.value for p in onnx.load(graph).metadata_props}
        training_rows = json.loads(props["calibration"])
        calibration = [*training_rows, [0.0] * 12, [1.0] * 12]
        write_json(stage / "calibration.json", {"input_data": [[x for row in calibration for x in row]]})
        settings = stage / "settings.json"
        args = ezkl.PyRunArgs()
        args.logrows = 12
        # Four base-256 digits cover 32 bits while keeping the range table small on CPU.
        args.decomp_base, args.decomp_legs = 256, 4
        args.input_visibility, args.output_visibility, args.param_visibility = "public", "public", "fixed"
        args.check_mode = "safe"
        await run_step(ezkl.gen_settings, model=graph, output=settings, py_run_args=args)
        await run_step(ezkl.calibrate_settings, data=stage / "calibration.json", model=graph, settings=settings,
                       target=target, scales=list(scales), max_logrows=15)
        config = order_range_tables(settings)
        rows = config["run_args"]["logrows"]
        if rows > 15:
            raise ValueError(f"calibration exceeded the Phase 2 logrows limit: {rows}")
        compiled = stage / "network.compiled"
        await run_step(ezkl.compile_circuit, model=graph, compiled_circuit=compiled, settings_path=settings)
        print(f"Compiled genuine circuit, logrows={rows}; obtaining ceremony SRS", flush=True)
        await public_srs(stage, root, rows)
        await run_step(ezkl.setup, model=compiled, vk_path=stage / "vk.key", pk_path=stage / "pk.key",
                       srs_path=stage / "kzg.srs")
        proving_ms = await create_proof(stage, training_rows[0], stage)
        proof_path = stage / "proof.json"
        start_verify = perf_counter()
        if await verify_file(stage, proof_path) is not True:
            raise RuntimeError("EZKL rejected its freshly generated proof")
        verify_ms = (perf_counter() - start_verify) * 1000
        snark = json.loads(proof_path.read_text())
        instances, = snark["instances"]
        prediction = await public_prediction(instances, training_rows[0], config)
        source = stage / "Halo2Verifier.sol"
        await run_step(ezkl.create_evm_verifier, vk_path=stage / "vk.key", settings_path=settings,
                       sol_code_path=source, abi_path=stage / "verifier.abi.json", srs_path=stage / "kzg.srs",
                       reusable=False)
        calldata = await encode_calldata(proof_path, stage / "calldata.bin")
        (stage / "calldata.hex").write_text("0x" + calldata.hex())
        lines = len(source.read_bytes().splitlines())
        if lines <= 200 or not calldata:
            raise ValueError("incomplete generated EVM verifier or calldata")
        report = {"onnxSha256": file_digest(graph), "modelCommitment": "0x" + file_digest(source),
                  "ezklVersion": ezkl.__version__, "logrows": rows, "publicInstances": len(instances),
                  "proofBytes": len(snark["proof"]), "calldataBytes": len(calldata), "verifierLines": lines,
                  "provingTimeMs": proving_ms, "verifyTimeMs": verify_ms, "verified": True, "prediction": prediction}
        write_json(stage / "manifest.json", report)
        ready = publish(stage, root, verifier)
        print(json.dumps({"bundle": str(ready), "setupSeconds": perf_counter() - start, **report}), flush=True)
        return ready


if __name__ == "__main__":
    asyncio.run(setup())
