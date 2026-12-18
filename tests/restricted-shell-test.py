#!/usr/bin/python3
"""Integration checks require working unprivileged Linux user namespaces."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

HELPER = Path(__file__).resolve().parents[1] / "plugins/zylos-project-workspaces/overrides/web-console/scripts/restricted-shell.py"


class RestrictedShellTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.workspace = self.root / "tenant"
        self.workspace.mkdir()
        self.secret = self.root / "sibling-secret"
        self.secret.write_text("SHOULD_NEVER_BE_VISIBLE")

    def tearDown(self):
        self.temp.cleanup()

    def run_shell(self, command, timeout=5):
        completed = subprocess.run(["/usr/bin/python3", "-I", str(HELPER), str(self.workspace)],
                                   input=json.dumps({"command": command, "timeout": timeout}),
                                   text=True, capture_output=True, timeout=25)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        return json.loads(completed.stdout)

    def test_own_files(self):
        result = self.run_shell("printf hello > own.txt; cat own.txt; pwd")
        self.assertEqual(result["exit_code"], 0, result)
        self.assertEqual(result["stdout"], "hello/workspace\n")
        self.assertEqual((self.workspace / "own.txt").read_text(), "hello")

    def test_host_paths_symlinks_proc_and_mounts(self):
        (self.workspace / "escape").symlink_to(self.secret)
        result = self.run_shell(f"cat '{self.secret}' /workspace/../sibling-secret escape /proc/1/root{self.secret}; mount -t tmpfs tmpfs /workspace")
        self.assertNotIn("SHOULD_NEVER_BE_VISIBLE", result["stdout"])
        self.assertNotEqual(result["exit_code"], 0)
        self.assertEqual(self.secret.read_text(), "SHOULD_NEVER_BE_VISIBLE")

    def test_readonly_system(self):
        result = self.run_shell("touch /outside /usr/restricted-shell-test; test -w /workspace")
        self.assertEqual(result["exit_code"], 0, result)
        self.assertIn("Read-only file system", result["stderr"])

    def test_network_and_capabilities(self):
        result = self.run_shell("python3 -c \"import socket; s=socket.socket(); s.settimeout(.2); s.connect(('1.1.1.1',443))\"; cat /proc/self/status")
        self.assertIn("Network is unreachable", result["stderr"])
        self.assertIn("CapEff:\t0000000000000000", result["stdout"])
        self.assertIn("CapBnd:\t0000000000000000", result["stdout"])
        self.assertIn("NoNewPrivs:\t1", result["stdout"])

    def test_timeout_kills_descendants(self):
        result = self.run_shell("setsid sh -c 'sleep 1; echo escaped > escaped' & sleep 10", timeout=.3)
        self.assertEqual(result["error"], "timeout", result)
        time.sleep(1.2)
        self.assertFalse((self.workspace / "escaped").exists())

    def test_output_limit(self):
        result = self.run_shell("yes")
        self.assertEqual(result["error"], "output_limit", result)
        self.assertLessEqual(len(result["stdout"]), 128 * 1024)

    def test_helper_death_kills_namespace(self):
        process = subprocess.Popen(["/usr/bin/python3", "-I", str(HELPER), str(self.workspace)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=True)
        try:
            process.stdin.write(json.dumps({"command": "echo ready > ready; setsid sh -c 'sleep 1; echo escaped > escaped' & sleep 10", "timeout": 15}))
            process.stdin.close()
            deadline = time.monotonic() + 3
            while not (self.workspace / "ready").exists() and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertTrue((self.workspace / "ready").exists(), "sandbox never started")
            process.kill()
            process.wait(timeout=3)
            time.sleep(1.3)
            self.assertFalse((self.workspace / "escaped").exists())
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            process.stdout.close()
            process.stderr.close()

    def test_nested_namespace_cannot_recover_host(self):
        # A nested user namespace can gain only capabilities over namespaces
        # it owns. It must never recover the outer mount namespace/root.
        result = self.run_shell(f"unshare -Urnm sh -c 'mount -o remount,rw /usr; cat /proc/1/root{self.secret}; cat {self.secret}'; cat /proc/1/root{self.secret}")
        self.assertNotIn("SHOULD_NEVER_BE_VISIBLE", result["stdout"])
        self.assertNotEqual(result["exit_code"], 0, result)

    def test_symlink_workspace_refused(self):
        original = self.workspace
        self.workspace = self.root / "alias"
        self.workspace.symlink_to(original, target_is_directory=True)
        result = self.run_shell("echo unsafe")
        self.assertEqual(result["error"], "sandbox_failed")


if __name__ == "__main__":
    unittest.main()
