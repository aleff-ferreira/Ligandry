"""Install the account station's syscall policy before reading any inputs.

The long-lived Landlock domain names the original /etc/ld.so.cache. After
a package upgrade it cannot read a replacement inode. Bind libseccomp's
stable SONAME directly, as on the pool workers. No library discovery
process or broader filesystem grant is needed during a cold start.
"""
import ctypes as c
import errno
import socket


# libseccomp 2, <seccomp.h>. Use the fixed-signature array API, never varargs.
_ALLOW = 0x7FFF0000
_DENY = 0x00050000 | errno.EPERM
_NOT_EQUAL = 1
_DENIED = (
    "connect", "ptrace", "process_vm_readv", "process_vm_writev", "pidfd_getfd", "io_uring_setup",
    "mount", "unshare", "setns", "bpf", "keyctl", "perf_event_open",
)


class _Comparison(c.Structure):
    _fields_ = (("arg", c.c_uint), ("op", c.c_int), ("a", c.c_uint64), ("b", c.c_uint64))


def _library():
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = (c.c_uint32,)
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = (c.c_char_p,)
    lib.seccomp_syscall_resolve_name.restype = c.c_int
    lib.seccomp_rule_add_array.argtypes = (c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.POINTER(_Comparison))
    lib.seccomp_rule_add_array.restype = c.c_int
    lib.seccomp_load.argtypes = (c.c_void_p,)
    lib.seccomp_load.restype = c.c_int
    lib.seccomp_release.argtypes = (c.c_void_p,)
    lib.seccomp_release.restype = None
    return lib


def install():
    """Allow local socket creation only. Deny every outbound connect."""
    lib = _library()
    ctx = lib.seccomp_init(_ALLOW)
    if not ctx:
        raise RuntimeError("Cannot create the station syscall filter")
    try:
        for name in (*_DENIED, "socket"):
            number = lib.seccomp_syscall_resolve_name(name.encode("ascii"))
            if number < 0:
                raise RuntimeError(f"Unknown station syscall: {name}")
            condition = _Comparison(0, _NOT_EQUAL, socket.AF_UNIX, 0) if name == "socket" else None
            count = 1 if condition is not None else 0
            if lib.seccomp_rule_add_array(ctx, _DENY, number, count, condition) != 0:
                raise RuntimeError(f"Cannot add the station rule for {name}")
        if lib.seccomp_load(ctx) != 0:
            raise RuntimeError("Cannot install the station syscall filter")
    finally:
        lib.seccomp_release(ctx)
