#!/usr/bin/env python3
"""
Writingway app server.

Serves the app assets and exposes a small JSON API for
filesystem-backed project saves.
"""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import stat
import tarfile
import tempfile
import threading
import urllib.request
import zipfile
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from writingway_update import clear_update, safe_child, stage_update, update_status, write_json


HOST = "127.0.0.1"
PORT = int(os.environ.get("WRITINGWAY_PORT", "8000"))
ROOT = Path(__file__).resolve().parent.parent
PROJECTS_DIR = ROOT / "projects"
MODELS_DIR = ROOT / "models"
LLAMA_DIR = ROOT / "llama"
LLAMA_RELEASE_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest"
HTTP_HEADERS = {
    "User-Agent": "Writingway/2.0",
    "Accept": "application/vnd.github+json",
}


def json_bytes(payload: dict) -> bytes:
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def sanitize_filename(value: str) -> str:
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1F]+', "_", value or "").strip()
    safe = re.sub(r"\s+", " ", safe).strip(" .")
    return safe[:80] or "project"


def validated_project_id(value) -> str:
    if not isinstance(value, (str, int)) or isinstance(value, bool) or not re.fullmatch(
        r"[A-Za-z0-9_-]{1,80}", str(value)
    ) or re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", str(value)):
        raise ValueError("Invalid project ID")
    return str(value)


def project_filename(project: dict) -> str:
    project_id = validated_project_id(project.get("id"))
    safe_name = sanitize_filename(str(project.get("name") or "project"))
    return f"{safe_name}--{project_id}.json"


def project_backup_dir(project_id: str) -> Path:
    return safe_child(ROOT, "project-backups", validated_project_id(project_id))


def runtime_platform() -> tuple[str, str]:
    system = platform.system().lower()
    machine = platform.machine().lower()

    if system == "darwin":
        platform_id = "macos"
    elif system == "windows":
        platform_id = "windows"
    else:
        platform_id = system

    if machine in {"x86_64", "amd64"}:
        arch = "x64"
    elif machine in {"arm64", "aarch64"}:
        arch = "arm64"
    else:
        arch = machine

    return platform_id, arch


def llama_server_filename() -> str:
    platform_id, _ = runtime_platform()
    return "llama-server.exe" if platform_id == "windows" else "llama-server"


def llama_server_path() -> Path:
    return LLAMA_DIR / llama_server_filename()


def find_gguf_models() -> list[str]:
    if not MODELS_DIR.exists():
        return []
    return sorted(path.name for path in MODELS_DIR.glob("*.gguf") if path.is_file())


def llama_install_choices(platform_id: str, arch: str) -> list[dict]:
    if platform_id not in {"windows", "linux", "macos"} or arch not in {"x64", "arm64"}:
        return []

    choices = [{"id": "cpu", "label": "CPU", "description": "Runs on the CPU. Slowest, but works on most systems."}]

    if platform_id == "windows" and arch == "x64":
        choices.append(
            {
                "id": "cuda",
                "label": "NVIDIA GPU (CUDA)",
                "description": "Use this if you have an NVIDIA GPU with CUDA drivers installed.",
            }
        )

    return choices


def runtime_info() -> dict:
    platform_id, arch = runtime_platform()
    gguf_models = find_gguf_models()
    has_llama = llama_server_path().exists()
    install_choices = llama_install_choices(platform_id, arch)

    return {
        "ok": True,
        "platform": platform_id,
        "arch": arch,
        "hasGGUFModels": len(gguf_models) > 0,
        "ggufModels": gguf_models,
        "hasLlamaServer": has_llama,
        "llamaServerPath": str(llama_server_path().relative_to(ROOT)),
        "localAIAvailable": has_llama and len(gguf_models) > 0,
        "llamaSetupRecommended": len(gguf_models) > 0 and not has_llama and len(install_choices) > 0,
        "llamaInstallChoices": install_choices,
    }


def backup_filename(project: dict) -> str:
    project_id = validated_project_id(project.get("id"))
    safe_name = sanitize_filename(str(project.get("name") or "project"))
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
    return f"{timestamp}--{safe_name}--{project_id}.json"


def github_json(url: str) -> dict:
    request = urllib.request.Request(url, headers=HTTP_HEADERS)
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def select_llama_asset(assets: list[dict], platform_id: str, arch: str, variant: str) -> dict:
    excluded_gpu_terms = ("vulkan", "rocm", "openvino", "sycl", "hip")

    scored: list[tuple[int, dict]] = []
    for asset in assets:
        name = str(asset.get("name") or "").lower()
        if not name or not (
            name.endswith(".zip")
            or name.endswith(".tar.gz")
            or name.endswith(".tgz")
        ):
            continue

        score = 0

        if platform_id == "windows":
            if "win" not in name or arch not in name:
                continue
            score += 20
            if variant == "cuda":
                if "cuda" not in name:
                    continue
                score += 20
                if "cudart" in name:
                    score += 5
            else:
                if "cuda" in name or any(term in name for term in excluded_gpu_terms):
                    continue
                score += 10
        elif platform_id == "linux":
            if not any(term in name for term in ("ubuntu", "linux")) or arch not in name:
                continue
            score += 20
            if variant != "cpu":
                continue
            if any(term in name for term in excluded_gpu_terms):
                continue
            score += 10
        elif platform_id == "macos":
            if "macos" not in name or arch not in name:
                continue
            score += 20
            if variant != "cpu":
                continue
            score += 10
        else:
            continue

        if "server" in name:
            score += 3
        if name.endswith(".zip"):
            score += 1
        scored.append((score, asset))

    if not scored:
        raise RuntimeError(f"Could not find a llama.cpp asset for {platform_id}/{arch} ({variant}).")

    scored.sort(key=lambda item: (-item[0], len(str(item[1].get("name") or ""))))
    return scored[0][1]


def download_file(url: str, destination: Path) -> None:
    request = urllib.request.Request(url, headers=HTTP_HEADERS)
    with urllib.request.urlopen(request, timeout=120) as response, destination.open("wb") as out_file:
        shutil.copyfileobj(response, out_file)


def archive_path_check(root, name):
    if any(part == ".." for part in name.replace("\\", "/").split("/")) or "\\" in name or ":" in name:
        raise ValueError("Invalid archive member path")
    safe_child(root, name)


def extract_archive(archive_path: Path, target_dir: Path) -> None:
    with tempfile.TemporaryDirectory() as temp_dir_str:
        temp_dir = Path(temp_dir_str)

        if archive_path.name.endswith(".zip"):
            with zipfile.ZipFile(archive_path, "r") as archive:
                for member in archive.infolist():
                    if stat.S_ISLNK(member.external_attr >> 16):
                        raise ValueError("Linked archive entries are not supported")
                    archive_path_check(temp_dir, member.filename)
                archive.extractall(temp_dir)
        elif archive_path.name.endswith(".tar.gz") or archive_path.name.endswith(".tgz"):
            with tarfile.open(archive_path, "r:gz") as archive:
                for member in archive.getmembers():
                    if not (member.isdir() or member.isfile()):
                        raise ValueError("Unsupported archive entry")
                    archive_path_check(temp_dir, member.name)
                archive.extractall(temp_dir)
        else:
            raise RuntimeError(f"Unsupported archive type: {archive_path.name}")

        entries = [p for p in temp_dir.iterdir() if p.name != "__MACOSX"]
        source_root = entries[0] if len(entries) == 1 and entries[0].is_dir() else temp_dir

        if target_dir.exists():
            shutil.rmtree(target_dir)
        target_dir.mkdir(parents=True, exist_ok=True)

        for item in source_root.iterdir():
            destination = target_dir / item.name
            if item.is_dir():
                shutil.copytree(item, destination, dirs_exist_ok=True)
            else:
                shutil.copy2(item, destination)


def ensure_llama_server_executable() -> None:
    executable = llama_server_path()
    if not executable.exists():
        nested = list(LLAMA_DIR.rglob(llama_server_filename()))
        if nested:
            source = nested[0]
            target = LLAMA_DIR / llama_server_filename()
            if source != target:
                shutil.copy2(source, target)
                executable = target

    if not executable.exists():
        raise RuntimeError("llama-server executable was not found after extraction.")

    if runtime_platform()[0] != "windows":
        executable.chmod(executable.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def install_llama_cpp(variant: str) -> dict:
    info = runtime_info()
    platform_id = info["platform"]
    arch = info["arch"]

    supported_variants = {choice["id"] for choice in info["llamaInstallChoices"]}
    if variant not in supported_variants:
        raise RuntimeError(f"Unsupported install choice: {variant}")

    release = github_json(LLAMA_RELEASE_API)
    asset = select_llama_asset(release.get("assets") or [], platform_id, arch, variant)
    asset_name = str(asset.get("name") or "")
    asset_url = str(asset.get("browser_download_url") or "")
    if not asset_name or Path(asset_name).name != asset_name or any(c in asset_name for c in "\\:") or (
        urlparse(asset_url).scheme != "https" or urlparse(asset_url).hostname != "github.com"
    ):
        raise RuntimeError("Selected llama.cpp release asset is missing download metadata.")

    safe_child(ROOT, "llama")
    LLAMA_DIR.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as temp_dir_str:
        temp_dir = Path(temp_dir_str)
        archive_path = temp_dir / asset_name
        download_file(asset_url, archive_path)
        extract_archive(archive_path, LLAMA_DIR)

    ensure_llama_server_executable()

    return {
        "ok": True,
        "installed": True,
        "assetName": asset_name,
        "platform": platform_id,
        "arch": arch,
        "variant": variant,
        "llamaServerPath": str(llama_server_path().relative_to(ROOT)),
        "requiresRestart": True,
    }


FILES_LOCK = threading.Lock()
UPDATE_LOCK = threading.Lock()
INSTALL_LOCK = threading.Lock()
MAX_JSON = 128 * 1024 * 1024


def configured_ports() -> dict:
    """The three service ports, read from the launcher's environment (defaults match
    the historic hard-coded values so an unconfigured install is unchanged)."""

    def _port(name: str, default: int) -> int:
        try:
            value = int(os.environ.get(name, str(default)))
        except (TypeError, ValueError):
            return default
        return value if 0 < value < 65536 else default

    return {
        "port": _port("WRITINGWAY_PORT", PORT),
        "aiPort": _port("WRITINGWAY_AI_PORT", 8080),
    }


class WritingwayHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def authorize(self, *, json_post=False):
        port = self.server.server_port
        allowed = {f"localhost:{port}", f"127.0.0.1:{port}"}
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if host not in allowed or (origin is not None and origin != f"http://{host}") or (
            self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}
        ):
            self.respond_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Local Writingway requests only"})
            return False
        if json_post and (self.headers.get_content_type() != "application/json" or origin != f"http://{host}"):
            self.respond_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Expected a same-origin JSON request"})
            return False
        return True

    def send_head(self):
        if not self.authorize():
            return None
        path = unquote(urlparse(self.path).path)
        if path == "/":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", "/main.html")
            self.end_headers()
            return None
        parts = path.lstrip("/").split("/")
        allowed = path in {"/main.html", "/favicon.ico"} or (
            len(parts) > 1 and parts[0] == "src" and "\\" not in path and ":" not in path and "\x00" not in path and
            not any(not part or part.startswith(".") for part in parts) and
            Path(parts[-1]).suffix in {".js", ".css", ".html", ".map"}
        )
        if allowed:
            try:
                if safe_child(ROOT, *parts).is_file():
                    return super().send_head()
            except (OSError, ValueError):
                pass
        self.send_error(HTTPStatus.NOT_FOUND)
        return None

    def respond_json(self, status: int, payload: dict) -> None:
        body = json_bytes(payload)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.authorize():
            return
        parsed = urlparse(self.path)

        if parsed.path == "/writingway-config.js":
            # Served synchronously so the front-end reads real ports before any
            # script runs (a runtime fetch would race and silently fall back).
            body = ("window.WritingwayConfig = "
                    + json.dumps(configured_ports(), separators=(",", ":")) + ";\n").encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/writingway.json":
            self.respond_json(HTTPStatus.OK, configured_ports())
            return

        if parsed.path == "/api/health":
            self.respond_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "service": "writingway-server",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                },
            )
            return
        if parsed.path == "/api/runtime-info":
            self.respond_json(HTTPStatus.OK, runtime_info())
            return
        if parsed.path == "/api/list-backups":
            self.handle_list_backups(parsed.query)
            return
        if parsed.path == "/api/get-backup":
            self.handle_get_backup(parsed.query)
            return
        if parsed.path == "/api/update/status":
            self.run_update_action(update_status)
            return
        super().do_GET()

    def do_POST(self):
        if not self.authorize(json_post=True):
            return
        if self.path in {"/api/update/download", "/api/update/clear"}:
            payload = self.read_json_payload()
            if payload is not None:
                action = (lambda: stage_update(payload.get("sha"))) if self.path.endswith("/download") else clear_update
                if not UPDATE_LOCK.acquire(blocking=False):
                    self.respond_json(HTTPStatus.CONFLICT, {"ok": False, "error": "An update action is in progress"})
                    return
                try:
                    self.run_update_action(action)
                finally:
                    UPDATE_LOCK.release()
            return
        if self.path == "/api/save-project":
            self.handle_save_project()
            return
        if self.path == "/api/install-llama":
            self.handle_install_llama()
            return
        if self.path == "/api/create-backup":
            self.handle_create_backup()
            return
        if self.path == "/api/shutdown":
            self.handle_shutdown()
            return
        self.respond_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})

    def run_update_action(self, action):
        try:
            self.respond_json(HTTPStatus.OK, {"ok": True, **(action() or {})})
        except Exception as error:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(error)})

    def read_json_payload(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_JSON:
                raise ValueError("Invalid body size")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("Expected a JSON object")
            return payload
        except (ValueError, UnicodeError):
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid JSON request"})
            return None

    def save_snapshot(self, *, backup=False):
        payload = self.read_json_payload()
        if payload is None:
            return
        try:
            project = payload.get("project")
            if not isinstance(project, dict):
                raise ValueError("Missing project payload")
            project_id = validated_project_id(project.get("id"))
            with FILES_LOCK:
                folder = project_backup_dir(project_id) if backup else safe_child(ROOT, "projects")
                folder.mkdir(parents=True, exist_ok=True)
                filename = backup_filename(project) if backup else project_filename(project)
                target = safe_child(folder, filename)
                timestamp = datetime.now(timezone.utc).isoformat()
                key = "localBackup" if backup else "filesystemSave"
                payload["localBackupSavedAt" if backup else "filesystemSavedAt"] = timestamp
                payload[f"{key}Version"] = 1
                write_json(target, payload)
                if not backup:
                    # Keep any previous snapshot until its replacement is on disk.
                    for old in folder.glob(f"*--{project_id}.json"):
                        if old != target and not old.is_symlink() and old.is_file():
                            try:
                                old.unlink()
                            except OSError:
                                pass
            result = {"ok": True, "path": str(target.relative_to(ROOT)), "filename": filename}
            if backup:
                result.update(backupId=filename, timestamp=timestamp)
            self.respond_json(HTTPStatus.OK, result)
        except ValueError as error:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(error)})
        except OSError:
            self.respond_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": "Could not write the project snapshot"})

    def handle_save_project(self):
        self.save_snapshot()

    def handle_create_backup(self):
        self.save_snapshot(backup=True)

    def handle_install_llama(self):
        payload = self.read_json_payload()
        if payload is None:
            return

        variant = str(payload.get("variant") or "cpu").strip().lower()
        try:
            with INSTALL_LOCK:
                self.respond_json(HTTPStatus.OK, install_llama_cpp(variant))
        except Exception as exc:
            self.respond_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": str(exc)},
            )

    def handle_shutdown(self):
        self.respond_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "message": "Writingway is shutting down. Restart the launcher to enable local AI.",
            },
        )
        threading.Thread(target=self.server.shutdown, daemon=True).start()

    def handle_list_backups(self, query: str):
        params = parse_qs(query or "")
        project_id = (params.get("projectId") or [""])[0].strip()
        if not project_id:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing projectId"})
            return

        try:
            backup_dir = project_backup_dir(project_id)
            backups = []
            if backup_dir.exists():
                for backup_file in sorted(backup_dir.glob("*.json"), reverse=True):
                    if backup_file.is_symlink() or not backup_file.is_file():
                        continue
                    stat = backup_file.stat()
                    backups.append(
                        {
                            "id": backup_file.name,
                            "timestamp": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                            "path": str(backup_file.relative_to(ROOT)),
                            "size": stat.st_size,
                        }
                    )

            self.respond_json(HTTPStatus.OK, {"ok": True, "backups": backups})
        except ValueError as exc:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
        except Exception as exc:
            self.respond_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": str(exc)},
            )

    def handle_get_backup(self, query: str):
        params = parse_qs(query or "")
        project_id = (params.get("projectId") or [""])[0].strip()
        backup_id = (params.get("backupId") or [""])[0].strip()
        if not project_id or not backup_id:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Missing projectId or backupId"})
            return

        if not backup_id.endswith(".json") or Path(backup_id).name != backup_id or any(
            char in backup_id for char in "\\:\x00"
        ):
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid backupId"})
            return

        try:
            backup_file = safe_child(project_backup_dir(project_id), backup_id)
            if not backup_file.exists() or not backup_file.is_file():
                self.respond_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Backup not found"})
                return

            with backup_file.open("r", encoding="utf-8") as f:
                backup = json.load(f)

            self.respond_json(HTTPStatus.OK, {"ok": True, "backup": backup})
        except ValueError as exc:
            self.respond_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
        except Exception as exc:
            self.respond_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": str(exc)},
            )


def main(port=PORT):
    safe_child(ROOT, "projects").mkdir(exist_ok=True)
    safe_child(ROOT, "project-backups").mkdir(exist_ok=True)
    server = ThreadingHTTPServer((HOST, port), WritingwayHandler)
    print(f"Writingway server running at http://{HOST}:{server.server_port}", flush=True)
    print(f"Project saves will be written to {PROJECTS_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nWritingway server stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
