"""Fixed, data-free acceptance test run inside the exact engine namespace."""
import ctypes as ct
import json
import os
import socket
import sys
import uuid
from pathlib import Path


def check(value, operation):
    if not value:
        raise RuntimeError(operation)


def call(fn, *args):
    result = fn(*args)
    check(result == 0, f"{fn.__name__} failed ({result})")


def cuda():
    driver = ct.CDLL("libcuda.so.1")
    call(driver.cuInit, 0)
    count = ct.c_int()
    call(driver.cuDeviceGetCount, ct.byref(count))
    check(count.value == 1, "Expected a single CUDA device")
    identifier = ct.create_string_buffer(16)
    call(driver.cuDeviceGetUuid_v2, identifier, 0)
    expected = os.environ["CUDA_VISIBLE_DEVICES"]
    check("GPU-" + str(uuid.UUID(bytes=identifier.raw)) == expected, "Unexpected CUDA device")
    context = ct.c_void_p()
    call(driver.cuDevicePrimaryCtxRetain, ct.byref(context), 0)
    call(driver.cuCtxSetCurrent, context)
    address = ct.c_uint64()
    size = ct.c_size_t(1 << 20)
    call(driver.cuMemAlloc_v2, ct.byref(address), size)
    try:
        call(driver.cuMemsetD8_v2, address, 0x3A, size)
        result = ct.create_string_buffer(size.value)
        call(driver.cuMemcpyDtoH_v2, result, address, size)
        check(result.raw == b":" * size.value, "CUDA round trip")
    finally:
        call(driver.cuMemFree_v2, address)
        call(driver.cuDevicePrimaryCtxRelease_v2, 0)
    return {"cuda_uuid_matches": True, "cuda_bytes_verified": size.value}


def opencl():
    cl = ct.CDLL("libOpenCL.so.1")
    platforms = (ct.c_void_p * 8)()
    number = ct.c_uint()
    call(cl.clGetPlatformIDs, 8, platforms, ct.byref(number))
    check(number.value == 1, "Expected one OpenCL platform")
    devices = (ct.c_void_p * 8)()
    call(cl.clGetDeviceIDs, ct.c_void_p(platforms[0]), ct.c_ulong(4), 8, devices, ct.byref(number))
    check(number.value == 1, f"Expected one OpenCL GPU, saw {number.value}")
    device = ct.c_void_p(devices[0])
    name = ct.create_string_buffer(256)
    call(cl.clGetDeviceInfo, device, 0x102B, ct.sizeof(name), name, None)
    identifier = ct.create_string_buffer(16)
    call(cl.clGetDeviceInfo, device, 0x106A, ct.sizeof(identifier), identifier, None)
    check("GPU-" + str(uuid.UUID(bytes=identifier.raw)) == os.environ["CUDA_VISIBLE_DEVICES"],
          "Unexpected OpenCL device")
    return {"opencl_uuid_matches": True, "opencl": name.value.decode()}


def torch_check():
    import torch

    check(torch.cuda.device_count() == 1, "torch GPU count")
    x = torch.eye(256, device="cuda")
    y = x @ x
    check(float(y.sum().item()) == 256, "torch matrix multiplication")
    return {"torch": str(torch.__version__), "cuda": str(torch.version.cuda),
            "matrix": True, "name": torch.cuda.get_device_name(0)}


def isolation():
    check(len(list(Path("/dev").glob("nvidia[0-9]*"))) == 1, "GPU isolation")
    check(not Path("/home").exists() and not Path("/var/lib/ligandry-node").exists(), "Home isolation")
    check(os.statvfs("/runtime").f_flag & os.ST_RDONLY, "Runtime protection")
    check(os.statvfs("/code").f_flag & os.ST_RDONLY, "Code protection")
    check("Seccomp:\t2" in Path("/proc/self/status").read_text(), "Missing seccomp")
    check(os.geteuid() != 0, "Root user")
    try:
        with socket.socket() as sock:
            sock.connect(("127.0.0.1", 80))
    except PermissionError:
        return {"isolated": True, "cpu_threads": len(os.sched_getaffinity(0))}
    raise RuntimeError("Network policy")


if __name__ == "__main__":
    report = {**isolation(), **cuda(), **opencl()}
    if sys.argv[1:] == ["torch"]:
        report.update(torch_check())
    print(json.dumps(report), flush=True)
