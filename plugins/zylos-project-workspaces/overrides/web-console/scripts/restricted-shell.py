#!/usr/bin/python3
"""Fail-closed Linux namespace shell. Trusted caller supplies tenant directory.

stdin: {"command": str, "timeout": seconds}; stdout: bounded JSON result.
No credential/configuration directories are mounted into the sandbox.
"""
import ctypes
import json
import os
import resource
import selectors
import signal
import subprocess
import sys
import tempfile
import time

MAX_OUTPUT = 128 * 1024
ENV = {"PATH": "/usr/bin:/bin", "HOME": "/workspace", "TMPDIR": "/tmp",
       "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"}


def mount(*args):
    subprocess.run(["/usr/bin/mount", *args], check=True, env=ENV,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.PIPE, close_fds=True)


def drop_capabilities():
    libc = ctypes.CDLL(None, use_errno=True)
    # Drop the bounding set while CAP_SETPCAP is still present. Linux supports
    # fewer than 64 capabilities; EINVAL marks unsupported capability numbers.
    for cap in range(64):
        if libc.prctl(24, cap, 0, 0, 0) != 0 and ctypes.get_errno() != 22:
            raise OSError(ctypes.get_errno(), "capability bounding-set drop failed")
    if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
        raise OSError(ctypes.get_errno(), "no_new_privs failed")

    class Header(ctypes.Structure):
        _fields_ = [("version", ctypes.c_uint32), ("pid", ctypes.c_int)]

    class Caps(ctypes.Structure):
        _fields_ = [("effective", ctypes.c_uint32), ("permitted", ctypes.c_uint32),
                    ("inheritable", ctypes.c_uint32)]

    header, caps = Header(0x20080522, 0), (Caps * 2)()
    if libc.capset(ctypes.byref(header), ctypes.byref(caps)) != 0:
        raise OSError(ctypes.get_errno(), "capability drop failed")


def inside(workspace, root, command):
    mount("--make-rprivate", "/")
    mount("-t", "tmpfs", "-o", "size=64m,nosuid,nodev", "tmpfs", root)
    # Bind each merged-/usr path to a directory, avoiding host absolute symlinks.
    for name in ("usr", "bin", "lib", "lib64"):
        source = os.path.realpath("/" + name)
        if not os.path.isdir(source):
            continue
        target = root + "/" + name
        os.mkdir(target)
        mount("--bind", source, target)
        mount("-o", "remount,bind,ro,nosuid,nodev", target)
    for name in ("workspace", "tmp", "proc", "dev"):
        os.mkdir(root + "/" + name)
    mount("--bind", workspace, root + "/workspace")
    mount("-o", "remount,bind,nosuid,nodev", root + "/workspace")
    mount("-t", "tmpfs", "-o", "size=32m,nosuid,nodev,mode=1777", "tmpfs", root + "/tmp")
    mount("-t", "proc", "-o", "ro,nosuid,nodev,noexec", "proc", root + "/proc")
    for name in ("null", "zero", "random", "urandom"):
        target = root + "/dev/" + name
        with open(target, "wb"):
            pass
        mount("--bind", "/dev/" + name, target)
    os.symlink("/proc/self/fd", root + "/dev/fd")
    mount("-t", "tmpfs", "-o", "remount,ro,nosuid,nodev", "tmpfs", root)
    os.chroot(root)
    os.chdir("/workspace")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (15, 15))
    resource.setrlimit(resource.RLIMIT_NPROC, (64, 64))
    drop_capabilities()
    os.execve("/bin/sh", ["sh", "-c", command], ENV)


def run(workspace, command, timeout):
    absolute = os.path.abspath(workspace)
    if absolute != os.path.realpath(absolute) or not os.path.isdir(absolute):
        raise ValueError("Workspace must be an existing canonical directory without symlinks")
    if absolute == "/":
        raise ValueError("Root filesystem is not a tenant workspace")
    expected_parent = os.getpid()

    def kill_on_parent_death():
        # This helper is deliberately single-threaded: preexec_fn is safe here.
        # Register before exec and check afterwards to close the fork/prctl race.
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0:
            os._exit(125)
        if os.getppid() != expected_parent:
            os._exit(125)

    with tempfile.TemporaryDirectory(prefix="restricted-shell-") as root:
        process = subprocess.Popen(
            ["/usr/bin/unshare", "--user", "--map-root-user", "--mount", "--pid",
             "--fork", "--kill-child=SIGKILL", "--net", "--ipc", "--uts",
             "/usr/bin/python3", "-I", os.path.realpath(__file__), "--inside", absolute, root],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=ENV, close_fds=True, start_new_session=True,
            preexec_fn=kill_on_parent_death)
        process.stdin.write(json.dumps({"command": command}).encode())
        process.stdin.close()
        output = {"stdout": bytearray(), "stderr": bytearray()}
        selector = selectors.DefaultSelector()
        for name in output:
            selector.register(getattr(process, name), selectors.EVENT_READ, name)
        deadline, reason, total = time.monotonic() + timeout, None, 0
        try:
            while selector.get_map():
                if time.monotonic() >= deadline:
                    reason = "timeout"
                    break
                for key, _ in selector.select(min(0.1, max(0, deadline - time.monotonic()))):
                    chunk = os.read(key.fileobj.fileno(), 8192)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    available = MAX_OUTPUT - total
                    output[key.data].extend(chunk[:available])
                    total += min(len(chunk), available)
                    if len(chunk) > available:
                        reason = "output_limit"
                        break
                if reason:
                    break
            # Even if stdout/stderr were closed, enforce the wall-clock limit.
            if not reason:
                try:
                    process.wait(timeout=max(0.01, deadline - time.monotonic()))
                except subprocess.TimeoutExpired:
                    reason = "timeout"
        finally:
            # Namespace PID 1 death also kills escaped process groups/sessions.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            selector.close()
            process.stdout.close()
            process.stderr.close()
        return {"exit_code": process.returncode, "error": reason,
                **{name: bytes(data).decode("utf-8", "replace") for name, data in output.items()}}


def main():
    try:
        payload = json.loads(sys.stdin.buffer.read(65537))
        command = payload.get("command")
        if not isinstance(command, str) or not command or len(command.encode()) > 32768:
            raise ValueError("Command must contain 1 to 32768 bytes")
        if sys.argv[1] == "--inside":
            inside(sys.argv[2], sys.argv[3], command)
            return
        timeout = min(20.0, max(0.1, float(payload.get("timeout", 10))))
        if not __import__("math").isfinite(timeout):
            raise ValueError("Invalid timeout")
        result = run(sys.argv[1], command, timeout)
    except Exception as error:
        result = {"exit_code": 1, "error": "sandbox_failed", "stdout": "", "stderr": str(error)}
        if len(sys.argv) > 1 and sys.argv[1] == "--inside":
            print("Sandbox setup failed: " + str(error), file=sys.stderr)
            if isinstance(error, subprocess.CalledProcessError):
                print(error.stderr.decode("utf-8", "replace"), file=sys.stderr)
            sys.exit(125)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
