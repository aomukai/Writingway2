"""Custom port configuration: the app server reads WRITINGWAY_PORT /
WRITINGWAY_AI_PORT and serves them to the front-end synchronously."""

import os
import subprocess
import sys
import time
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "tools" / "writingway-server.py"


class PortConfigTests(unittest.TestCase):
    def _get(self, port, path):
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as response:
            return response.read().decode("utf-8")

    def _serve(self, port, ai_port):
        env = {**os.environ, "WRITINGWAY_PORT": str(port), "WRITINGWAY_AI_PORT": str(ai_port)}
        proc = subprocess.Popen(
            [sys.executable, str(SERVER)], env=env, cwd=str(ROOT),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        for _ in range(80):
            try:
                self._get(port, "/api/health")
                return proc
            except OSError:
                time.sleep(0.1)
        proc.terminate()
        self.fail("app server did not come up")

    def test_config_script_reflects_custom_ports(self):
        port, ai_port = 9567, 9578
        proc = self._serve(port, ai_port)
        try:
            js = self._get(port, "/writingway-config.js")
            self.assertTrue(js.startswith("window.WritingwayConfig ="))
            self.assertIn(f'"port":{port}', js)
            self.assertIn(f'"aiPort":{ai_port}', js)

            payload = self._get(port, "/writingway.json")
            self.assertIn(f'"port": {port}', payload)
            self.assertIn(f'"aiPort": {ai_port}', payload)
        finally:
            proc.terminate()
            proc.wait(timeout=10)

    def test_ai_port_defaults_to_8080_when_unset(self):
        port = 9568
        env = {k: v for k, v in os.environ.items() if k != "WRITINGWAY_AI_PORT"}
        env["WRITINGWAY_PORT"] = str(port)
        proc = subprocess.Popen(
            [sys.executable, str(SERVER)], env=env, cwd=str(ROOT),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        try:
            for _ in range(80):
                try:
                    self._get(port, "/api/health")
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                self.fail("app server did not come up")
            js = self._get(port, "/writingway-config.js")
            self.assertIn(f'"port":{port}', js)
            self.assertIn('"aiPort":8080', js)
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
