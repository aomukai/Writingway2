import contextlib
import http.client
import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch


TOOLS = Path(__file__).resolve().parent.parent / "tools"
sys.path.insert(0, str(TOOLS))
import writingway_update as updater

spec = importlib.util.spec_from_file_location("writingway_server", TOOLS / "writingway-server.py")
server_app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server_app)


class ServerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.root_patch = patch.object(server_app, "ROOT", self.root)
        self.root_patch.start()
        self.addCleanup(self.root_patch.stop)
        self.server = server_app.ThreadingHTTPServer(("127.0.0.1", 0), server_app.WritingwayHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        self.origin = f"http://localhost:{self.server.server_port}"

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, method, path, payload=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        request_headers = {"Host": self.origin.removeprefix("http://")}
        if payload is not None:
            request_headers.update({"Content-Type": "application/json", "Origin": self.origin})
        request_headers.update(headers or {})
        with contextlib.closing(connection):
            connection.request(method, path, json.dumps(payload) if payload is not None else None, request_headers)
            response = connection.getresponse()
            return response.status, response.read()

    def test_disk_save_replaces_only_after_success(self):
        url = "/api/save-project"
        old = {"project": {"id": "project-1", "name": "Original"}, "sceneContents": {"a": "old text"}}
        new = {"project": {"id": "project-1", "name": "Renamed"}, "sceneContents": {"a": "new text"}}
        self.assertEqual(self.request("POST", url, old)[0], 200)
        with patch.object(os, "replace", side_effect=OSError("injected replace failure")):
            self.assertEqual(self.request("POST", url, new)[0], 500)
        files = list((self.root / "projects").iterdir())
        self.assertEqual([file.name for file in files], ["Original--project-1.json"])
        self.assertEqual(json.loads(files[0].read_text())["sceneContents"]["a"], "old text")
        self.assertEqual(self.request("POST", url, new)[0], 200)
        self.assertEqual([file.name for file in (self.root / "projects").iterdir()], ["Renamed--project-1.json"])

    def test_backup_round_trip_and_project_scoping(self):
        payload = {"project": {"id": "abc", "name": "My book"}, "sceneContents": {"a": "author text"}}
        status, body = self.request("POST", "/api/create-backup", payload)
        self.assertEqual(status, 200)
        backup_id = json.loads(body)["backupId"].replace(" ", "%20")
        status, body = self.request("GET", f"/api/get-backup?projectId=abc&backupId={backup_id}")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["backup"]["sceneContents"], payload["sceneContents"])
        self.assertEqual(self.request("GET", f"/api/get-backup?projectId=def&backupId={backup_id}")[0], 404)

    def test_private_files_and_foreign_origins_are_blocked(self):
        self.assertEqual(self.request("GET", "/.git/config")[0], 404)
        self.assertEqual(self.request("GET", "/project-backups/")[0], 404)
        self.assertEqual(self.request("HEAD", "/projects/secret.json")[0], 404)
        self.assertEqual(self.request("GET", "/api/health", headers={"Host": "other.example"})[0], 403)
        self.assertEqual(self.request("POST", "/api/shutdown")[0], 403)
        self.assertEqual(self.request("POST", "/api/update/clear", {}, {"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request("POST", "/api/save-project", {"project": {"id": "../escape"}})[0], 400)
        self.assertEqual(self.request("GET", "/api/get-backup?projectId=abc&backupId=..%5Csecret.json")[0], 400)

    @unittest.skipIf(os.name == "nt", "Windows symlinks may require developer mode")
    def test_linked_backup_directories_are_rejected(self):
        (self.root / "project-backups").mkdir()
        (self.root / "outside").mkdir()
        (self.root / "project-backups" / "abc").symlink_to(self.root / "outside", target_is_directory=True)
        self.assertEqual(self.request("POST", "/api/create-backup", {"project": {"id": "abc"}})[0], 400)
        self.assertEqual(list((self.root / "outside").iterdir()), [])


class UpdateTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for path in ("src", "tools", "project-backups", "projects", ".update"):
            (self.root / path).mkdir()
        for name in ("main.html", "src/app.js", "tools/writingway-server.py",
                     "project-backups/valuable.json", "projects/valuable.json"):
            (self.root / name).write_text("original", encoding="utf-8")

    def stage(self, extra=None):
        folder, metadata, archive = updater.paths(self.root)
        with zipfile.ZipFile(archive, "w") as bundle:
            for name in (*sorted(updater.REQUIRED), "src/new.js", "projects/valuable.json", "project-backups/valuable.json"):
                bundle.writestr(f"Writingway2-test/{name}", "update")
            if extra:
                bundle.writestr(f"Writingway2-test/{extra}", "invalid")
        updater.write_json(metadata, {"sha": "a" * 40, "sha256": updater.checksum(archive)})

    def test_stage_validates_the_archive_before_marking_it_ready(self):
        self.stage()
        _, _, archive = updater.paths(self.root)
        valid = archive.read_bytes()
        updater.clear_update(self.root)
        with patch.object(updater.urllib.request, "urlopen", return_value=io.BytesIO(b"interrupted")):
            with self.assertRaises(zipfile.BadZipFile):
                updater.stage_update("a" * 40, self.root)
        self.assertFalse(updater.update_status(self.root)["ready"])
        with patch.object(updater.urllib.request, "urlopen", return_value=io.BytesIO(valid)) as download:
            updater.stage_update("a" * 40, self.root)
        self.assertEqual(download.call_args.args[0].full_url, f"https://github.com/{updater.REPO}/archive/{'a' * 40}.zip")
        self.assertTrue(updater.update_status(self.root)["ready"])
        self.assertTrue(updater.apply_update(self.root))

    def test_update_preserves_projects_and_backups(self):
        self.stage()
        self.assertTrue(updater.apply_update(self.root))
        self.assertEqual((self.root / "src/app.js").read_text(), "update")
        self.assertEqual((self.root / "src/new.js").read_text(), "update")
        for path in ("projects", "project-backups"):
            self.assertEqual((self.root / path / "valuable.json").read_text(), "original")
        self.assertEqual(updater.update_status(self.root), {"ready": False, "appliedSha": "a" * 40})

    def test_failed_update_rolls_back_app_and_removes_new_files(self):
        self.stage()
        replace = updater.replace_file

        def fail_last_apply(source, destination):
            if "new" in source.parts and destination.name == "new.js":
                replace(source, destination)
                raise OSError("injected failure")
            replace(source, destination)

        with patch.object(updater, "replace_file", side_effect=fail_last_apply):
            with self.assertRaisesRegex(OSError, "injected failure"):
                updater.apply_update(self.root)
        self.assertEqual((self.root / "main.html").read_text(), "original")
        self.assertEqual((self.root / "src/app.js").read_text(), "original")
        self.assertFalse((self.root / "src/new.js").exists())
        self.assertTrue(updater.update_status(self.root)["ready"])

    def test_recovery_after_interruption(self):
        self.stage()
        replace = updater.replace_file

        def interrupt(source, destination):
            replace(source, destination)
            if destination.name == "app.js":
                raise KeyboardInterrupt

        with patch.object(updater, "replace_file", side_effect=interrupt):
            with self.assertRaises(KeyboardInterrupt):
                updater.apply_update(self.root)
        self.assertFalse(updater.apply_update(self.root))
        self.assertEqual((self.root / "main.html").read_text(), "original")
        self.assertEqual((self.root / "src/app.js").read_text(), "original")
        self.assertFalse(updater.update_status(self.root)["ready"])

    def test_invalid_archive_is_rejected_before_replacing_files(self):
        self.stage("../invalid.js")
        with self.assertRaisesRegex(ValueError, "Invalid update archive path"):
            updater.apply_update(self.root)
        self.assertEqual((self.root / "main.html").read_text(), "original")


if __name__ == "__main__":
    unittest.main()
