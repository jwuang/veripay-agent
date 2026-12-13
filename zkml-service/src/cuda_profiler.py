"""Build and run the CUPTI activity tracer on demand."""

from contextlib import ExitStack, contextmanager
import ctypes
from functools import cache
from importlib.util import find_spec
import json
import os
from pathlib import Path
import platform
import subprocess
from tempfile import TemporaryDirectory


SOURCE = Path(__file__).with_name("cuda_tracer.c").resolve()
DEFAULT_TRACER = SOURCE.parents[2] / ".cache" / "libcuda_tracer.so"
CUPTI_LIBRARY = "libcupti.so.12"


def _package_roots(name):
    try:
        spec = find_spec(f"nvidia.{name}")
    except ModuleNotFoundError:
        return []
    return [Path(path) for path in spec.submodule_search_locations or ()] if spec else []


@cache
def _cuda_paths():
    arch = platform.machine()
    roots = [Path(os.environ[name]) for name in ("CUDA_HOME", "CUDA_PATH") if os.environ.get(name)]
    roots += [Path("/usr/local/cuda"), Path("/opt/cuda"), *sorted(Path("/usr/local").glob("cuda-12*"), reverse=True)]
    system = [
        path
        for root in roots
        for path in (root, root / "extras/CUPTI", root / "targets" / f"{arch}-linux")
    ]
    cupti = _package_roots("cuda_cupti") + system
    runtime = _package_roots("cuda_runtime") + system
    lib_dirs = [path for root in cupti + runtime for path in (root / "lib", root / "lib64")]
    lib_dirs += [Path(f"/usr/lib/{arch}-linux-gnu"), Path("/usr/lib64"), Path("/usr/lib")]
    library = next((path / CUPTI_LIBRARY for path in lib_dirs if (path / CUPTI_LIBRARY).is_file()),
                   CUPTI_LIBRARY)
    includes = []
    compiler = _package_roots("cuda_nvcc") + runtime
    # WSL can use the toolkit's compiler headers from the mounted host when needed.
    host_toolkit = Path("/mnt/c/Program Files/NVIDIA GPU Computing Toolkit/CUDA")
    compiler += sorted(host_toolkit.glob("v12.*"), reverse=True)
    for header, candidates in (("cupti.h", cupti), ("cuda.h", runtime), ("crt/host_defines.h", compiler)):
        include = next((root / "include" for root in candidates if (root / "include" / header).is_file()), None)
        if include is not None and include not in includes:
            includes.append(include)
    return includes, library


def compile_tracer():
    """Return the path to a tracer built from the current C source."""
    target = Path(os.environ.get("VERIPAY_CUDA_TRACER_SO", DEFAULT_TRACER)).resolve()
    if target.is_file() and target.stat().st_mtime_ns >= SOURCE.stat().st_mtime_ns:
        return target
    includes, library = _cuda_paths()
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target.parent) as build:
            candidate = Path(build) / target.name
            command = ["gcc", "-O2", "-shared", "-fPIC", "-pthread",
                       *(f"-I{path}" for path in includes), str(SOURCE), "-o", str(candidate),
                       str(library) if isinstance(library, Path) else f"-l:{library}", "-ldl"]
            subprocess.run(command, check=True, capture_output=True, text=True)
            candidate.replace(target)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(f"Could not compile CUDA tracer: {exc.stderr.strip()}") from exc
    except OSError as exc:
        raise RuntimeError(f"Could not build CUDA tracer: {exc}") from exc
    return target


@cache
def _load_tracer(path):
    _, library = _cuda_paths()
    try:
        cupti = ctypes.CDLL(str(library), mode=ctypes.RTLD_GLOBAL)
        tracer = ctypes.CDLL(str(path))
    except OSError as exc:
        raise RuntimeError(f"Could not load CUDA tracer: {exc}") from exc
    cupti.cuptiGetResultString.argtypes = (ctypes.c_int, ctypes.POINTER(ctypes.c_char_p))
    cupti.cuptiGetResultString.restype = ctypes.c_int
    for function, argtypes in (
        (tracer.tracer_init, ()),
        (tracer.tracer_begin_window, ()),
        (tracer.tracer_end_window, (ctypes.c_char_p,)),
    ):
        function.argtypes = argtypes
        function.restype = ctypes.c_int
    return cupti, tracer


def _check(cupti, function, *args):
    code = function(*args)
    if code == 0:
        return
    detail = os.strerror(-code) if code < 0 else f"CUPTI error {code}"
    if code > 0:
        message = ctypes.c_char_p()
        if cupti.cuptiGetResultString(code, ctypes.byref(message)) == 0 and message.value:
            detail = message.value.decode(errors="replace")
    raise RuntimeError(f"{function.__name__} failed: {detail}")


@contextmanager
def trace_cuda_window(trace_path=None):
    """Yield a dict populated with the completed CUDA activity and VRAM trace."""
    cupti, tracer = _load_tracer(compile_tracer())
    with ExitStack() as stack:
        if trace_path is None:
            trace_path = Path(stack.enter_context(TemporaryDirectory())) / "cuda-trace.json"
        path = Path(trace_path)
        result = {}
        _check(cupti, tracer.tracer_init)
        _check(cupti, tracer.tracer_begin_window)
        try:
            yield result
        finally:
            _check(cupti, tracer.tracer_end_window, os.fsencode(path))
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(data, dict):
                    raise ValueError("expected a JSON object")
                result.update(data)
            except (OSError, ValueError) as exc:
                raise RuntimeError(f"Could not read CUDA trace {path}: {exc}") from exc
