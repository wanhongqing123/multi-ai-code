#!/usr/bin/env python3
"""Resolve verified rusty_v8 artifacts for the bundled Codex build."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
import tomllib
import urllib.request


REPO_ROOT = Path(__file__).resolve().parents[1]
# Studio resolves pins from its independent, unmodified upstream checkout.
CODEX_ROOT = Path(os.environ.get("MAISTUDIO_CODEX_SOURCE", REPO_ROOT / "third_party/aicli/codex"))
CODEX_SCRIPTS = CODEX_ROOT / "scripts"
sys.path.insert(0, str(CODEX_SCRIPTS))

# 上游（2026-08 起）要求 codex_package.targets 在导入时就能读到 CODEX_REPO_ROOT，
# 否则直接 raise。上游自己是靠 `just assemble-codex-package` 设的，我们不走那条路，
# 所以在这里显式指向子模块根目录。
os.environ.setdefault("CODEX_REPO_ROOT", str(CODEX_ROOT))

from codex_package.targets import TARGET_SPECS  # noqa: E402


def matches(path: Path, digest: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def ensure_verified(path: Path, digest: str, url: str) -> None:
    """Only publish verified bytes. A failed refresh leaves the old cache intact."""
    if matches(path, digest):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        candidate = Path(directory) / path.name
        with urllib.request.urlopen(url, timeout=120) as src, candidate.open("wb") as dst:
            shutil.copyfileobj(src, dst)
        if not matches(candidate, digest):
            raise RuntimeError(f"V8 SHA-256 mismatch: {path.name}")
        candidate.replace(path)


def verified_pair(directory: Path, version: str, pins: dict[str, str]) -> dict[str, str]:
    """The ordered pair is archive first, then the matching generated binding."""
    keys = ("RUSTY_V8_ARCHIVE", "RUSTY_V8_SRC_BINDING_PATH")
    supplied = [os.environ.get(key) for key in keys]
    if any(supplied) and not all(supplied):
        raise RuntimeError("Supply both V8 archive and binding, or neither")
    result = {}
    for key, (name, digest), override in zip(keys, pins.items(), supplied, strict=True):
        if override:
            path = Path(override).resolve(strict=True)
            if not matches(path, digest):
                raise RuntimeError(f"V8 SHA-256 mismatch: {name}")
        else:
            path = directory / name
            url = f"https://github.com/openai/codex/releases/download/rusty-v8-v{version}"
            ensure_verified(path, digest, f"{url}/{name}?cache_bust={time.time_ns()}")
        result[key] = str(path)
        if key == "RUSTY_V8_ARCHIVE":
            # 让 rusty_v8 在链接前也使用同一摘要，并在固定值变化时刷新构建缓存。
            result["RUSTY_V8_ARCHIVE_SHA256"] = digest
    return result


def resolve_pair(target: str) -> dict[str, str]:
    # 0.179 的默认包构建改用 Bazel。桌面 Cargo 构建继续使用同一版本的预编译文件，
    # 两份摘要均来自本次签入的子模块，不信任下载站或缓存自带的摘要。
    lock = tomllib.loads((CODEX_ROOT / "codex-rs/Cargo.lock").read_text(encoding="utf-8"))
    (version,) = {pkg["version"] for pkg in lock["package"] if pkg["name"] == "v8"}
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Unexpected V8 version in Cargo.lock")
    suffix = version.replace(".", "_")
    manifest = CODEX_ROOT / "third_party/v8" / f"rusty_v8_{suffix}.sha256"
    checksums = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        digest, name = line.split()
        if name in checksums or not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError(f"Invalid V8 pin for {name}")
        checksums[name] = digest
    profile = f"ptrcomp_sandbox_release_{target}"
    archive = (f"rusty_v8_{profile}.lib.gz" if TARGET_SPECS[target].is_windows
               else f"librusty_v8_{profile}.a.gz")
    binding = f"src_binding_{profile}.rs"
    cache = Path(tempfile.gettempdir()) / "codex-package" / f"rusty-v8-{version}-{target}"
    return verified_pair(cache, version, {name: checksums[name] for name in (archive, binding)})


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in TARGET_SPECS:
        supported = ", ".join(sorted(TARGET_SPECS))
        raise SystemExit(f"usage: {Path(sys.argv[0]).name} <target>; supported: {supported}")

    if os.environ.get("RUSTY_V8_SKIP_DOWNLOAD") in {"true", "1", "yes"}:
        raise RuntimeError("Unset RUSTY_V8_SKIP_DOWNLOAD to link the verified V8 pair")
    env = {} if os.environ.get("V8_FROM_SOURCE") in {"true", "1", "yes"} else resolve_pair(sys.argv[1])
    print(json.dumps(env))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
