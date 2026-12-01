"""Stage and apply Writingway updates while preserving the author's local files."""

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
import urllib.request
import zipfile
from contextlib import contextmanager
from pathlib import Path, PurePosixPath


REPO = "aomukai/Writingway2"
ROOT = Path(__file__).resolve().parent.parent
APP_FILES = {"main.html", "favicon.ico", "start.sh", "start.bat", "README.md"}
APP_DIRS = {"src", "tools"}
REQUIRED = {
    "main.html", "start.sh", "start.bat", "src/app.js", "src/db.js", "src/styles.css",
    "src/vendor/alpine.min.js", "tools/writingway-server.py"
}
MAX_ARCHIVE_BYTES = 100 * 1024 * 1024


def safe_child(root, *parts):
    path = root.joinpath(*parts)
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Path is outside the application directory")
    for entry in (path, *path.parents):
        if entry == root:
            break
        if entry.is_symlink() or getattr(entry, "is_junction", lambda: False)():
            raise ValueError("Linked paths cannot be changed")
    return path


def atomic_write(path, write):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
            temp = Path(file.name)
            write(file)
            file.flush()
            os.fsync(file.fileno())
        if path.exists():
            temp.chmod(stat.S_IMODE(path.stat().st_mode))
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def write_json(path, data):
    atomic_write(path, lambda file: file.write((json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")))


def app_path(name):
    path = PurePosixPath(name)
    if any(part.endswith(".") or not re.fullmatch(r"[A-Za-z0-9_.-]+", part) or
           re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", part.split(".")[0])
           for part in path.parts):
        return False
    return name in APP_FILES or (
        len(path.parts) > 1 and path.parts[0] in APP_DIRS and
        not any(part.startswith(".") or part == "__pycache__" for part in path.parts)
    )


def archive_files(archive):
    members = {}
    seen = set()
    expanded_size = 0
    roots = set()
    for item in archive.infolist():
        raw = item.filename.rstrip("/")
        parts = raw.split("/")
        if any(not part or part in {".", ".."} or "\\" in part or ":" in part for part in parts):
            raise ValueError("Invalid update archive path")
        if stat.S_ISLNK(item.external_attr >> 16):
            raise ValueError("Update archive contains a symbolic link")
        if len(parts) < 2 or item.is_dir():
            continue
        roots.add(parts[0])
        name = "/".join(parts[1:])
        if not app_path(name):
            continue
        if name.casefold() in seen:
            raise ValueError("Duplicate update archive path")
        seen.add(name.casefold())
        expanded_size += item.file_size
        if expanded_size > MAX_ARCHIVE_BYTES:
            raise ValueError("Update archive exceeds the unpacked size limit")
        members[name] = item
    if len(roots) != 1 or not REQUIRED.issubset(members):
        raise ValueError("Archive is missing required Writingway files")
    return members


def paths(root):
    folder = safe_child(root, ".update")
    return folder, safe_child(folder, "ready.json"), safe_child(folder, "latest.zip")


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(64 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def update_status(root=ROOT):
    folder, ready, archive = paths(root)
    applied = safe_child(folder, "applied.json")
    return {
        "ready": ready.is_file() and archive.is_file(),
        "appliedSha": json.loads(applied.read_text(encoding="utf-8")).get("sha") if applied.is_file() else None
    }


class UpdateBusy(RuntimeError):
    pass


@contextmanager
def update_lock(root):
    folder, _, _ = paths(root)
    folder.mkdir(exist_ok=True)
    with safe_child(folder, "lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise UpdateBusy("Another Writingway updater is working in this folder") from error
        yield


def stage_update(sha, root=ROOT):
    with update_lock(root):
        download_archive(sha, root)


def download_archive(sha, root):
    if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Invalid update commit")
    folder, ready, archive = paths(root)
    if ready.is_file() and archive.is_file():
        raise ValueError("An update is already staged. Clear it before downloading another.")
    with tempfile.TemporaryDirectory(dir=folder) as directory:
        candidate = Path(directory) / "candidate.zip"
        request = urllib.request.Request(
            f"https://github.com/{REPO}/archive/{sha}.zip", headers={"User-Agent": "Writingway-Updater"}
        )
        with urllib.request.urlopen(request, timeout=30) as response, candidate.open("wb") as output:
            remaining = MAX_ARCHIVE_BYTES
            while block := response.read(64 * 1024):
                remaining -= len(block)
                if remaining < 0:
                    raise ValueError("Update download exceeds the size limit")
                output.write(block)
        with zipfile.ZipFile(candidate) as bundle:
            for item in archive_files(bundle).values():
                with bundle.open(item) as source:
                    while source.read(64 * 1024):
                        pass
        digest = checksum(candidate)
        os.replace(candidate, archive)
        write_json(ready, {"sha": sha, "sha256": digest})


def clear_update(root=ROOT):
    with update_lock(root):
        discard_download(root)


def discard_download(root):
    folder, ready, archive = paths(root)
    if safe_child(folder, "rollback.json").exists():
        raise RuntimeError("An update requires recovery. Restart Writingway before clearing it.")
    ready.unlink(missing_ok=True)
    archive.unlink(missing_ok=True)


def replace_file(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as inp:
        atomic_write(destination, lambda out: shutil.copyfileobj(inp, out))
    destination.chmod(stat.S_IMODE(source.stat().st_mode))


def rollback(root, journal):
    data = json.loads(journal.read_text(encoding="utf-8"))
    recovery = safe_child(journal.parent, data["directory"])
    if recovery.parent != journal.parent or not recovery.name.startswith("apply-"):
        raise ValueError("Invalid rollback directory")
    for name, existed in data["files"].items():
        if not app_path(name):
            raise ValueError("Invalid rollback path")
        target = safe_child(root, *name.split("/"))
        if existed:
            replace_file(safe_child(recovery, "old", *name.split("/")), target)
        else:
            target.unlink(missing_ok=True)
    journal.unlink()
    shutil.rmtree(recovery)


def apply_update(root=ROOT):
    with update_lock(root):
        return install_archive(root)


def install_archive(root):
    folder, ready, archive = paths(root)
    journal = safe_child(folder, "rollback.json")
    if journal.is_file():
        rollback(root, journal)
        discard_download(root)
        print("Recovered the previous Writingway installation.")
        return False
    if not ready.is_file():
        return False
    if not archive.is_file():
        raise ValueError("The staged update archive is missing")
    metadata = json.loads(ready.read_text(encoding="utf-8"))
    if metadata.get("sha256") and checksum(archive) != metadata["sha256"]:
        raise ValueError("The staged update archive failed its integrity check")

    recovery = Path(tempfile.mkdtemp(prefix="apply-", dir=folder))
    try:
        files = {}
        with zipfile.ZipFile(archive) as bundle:
            for name, item in archive_files(bundle).items():
                target = safe_child(root, *name.split("/"))
                if target.exists() and not target.is_file():
                    raise ValueError(f"Update expected a file at {name}")
                staged = recovery / "new" / name
                staged.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(item) as source, staged.open("wb") as out:
                    shutil.copyfileobj(source, out)
                staged.chmod(0o755 if name == "start.sh" else 0o644)
                files[name] = target.is_file()
                if files[name]:
                    original = recovery / "old" / name
                    original.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(target, original)

        write_json(journal, {"directory": recovery.name, "files": files})
        try:
            for name in files:
                replace_file(recovery / "new" / name, safe_child(root, *name.split("/")))
        except Exception:
            rollback(root, journal)
            raise
        journal.unlink()
        write_json(safe_child(folder, "applied.json"), {"sha": metadata.get("sha")})
        discard_download(root)
        return True
    finally:
        # Keep rollback originals if rollback itself failed.
        if not journal.exists() and recovery.is_dir():
            shutil.rmtree(recovery)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", required=True)
    parser.parse_args()
    try:
        if apply_update():
            print("Writingway update applied.")
            raise SystemExit(10)
    except UpdateBusy as error:
        print(error)
        raise SystemExit(2)
    except Exception as error:
        print(f"Writingway update failed: {error}")
        journal = ROOT / ".update" / "rollback.json"
        raise SystemExit(2 if journal.exists() else 1)
