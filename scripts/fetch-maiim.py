"""Fetch a single tagged MaiChat SDK without trusting archive paths or compiling MaiChat."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import tempfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import BadZipFile, ZipFile

REPO = "wanhongqing123/MaiChat"
LIBRARIES = {"darwin-arm64": "lib/libMaiIM.a", "win32-x64": "lib/MaiIM.lib"}
# Windows embeds OpenSSL, curl and SQLite in the session-capable library.
# Keep the original download cap and bound expanded archive contents separately.
LIMIT = 64 * 1024 * 1024
EXPANDED_LIMIT = 256 * 1024 * 1024


def download(url, limit):
    request = Request(url, headers={"User-Agent": "MaiStudio-MaiIM-build"})
    with urlopen(request, timeout=60) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError("MaiIM requires HTTPS")
        data = response.read(limit + 1)
        if not data or len(data) > limit:
            raise ValueError("Unexpected MaiIM response size")
        return data


def contents(blob, target, tag):
    """Return exactly the expected ordinary files. Never extract a supplied path."""
    expected = {"manifest.json", "include/MaiIM.h", LIBRARIES[target], "LICENSE.MaiChat", "LICENSE.nlohmann-json"}
    with ZipFile(io.BytesIO(blob)) as archive:
        entries = archive.infolist()
        if len(entries) != len(expected) or set(archive.namelist()) != expected:
            raise ValueError("Unexpected MaiIM SDK inventory")
        if sum(item.file_size for item in entries) > EXPANDED_LIMIT:
            raise ValueError("MaiIM SDK too large")
        for item in entries:
            if stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG):
                raise ValueError("Invalid MaiIM file type")
        files = {name: archive.read(name) for name in expected}
    manifest = json.loads(files["manifest.json"])
    platform, arch = target.split("-")
    fields = dict(name="MaiIM", release_tag=tag, abi=1, platform=platform, arch=arch,
                  target=target, header="include/MaiIM.h", library=LIBRARIES[target])
    if any(manifest.get(k) != v for k, v in fields.items()):
        raise ValueError("Incompatible MaiIM SDK")
    modes = manifest.get("session_transports")
    links = manifest.get("session_system_links")
    if not isinstance(modes, list) or not all(t in modes for t in ["quic", "tls", "wss"]) or not links:
        raise ValueError("MaiIM SDK lacks native session support")
    if not isinstance(manifest.get("version"), str) or not manifest["version"]:
        raise ValueError("Missing SDK version")
    if not re.fullmatch("[0-9a-f]{40}", manifest.get("commit", "")):
        raise ValueError("Missing release commit")
    for name in expected - {"manifest.json"}:
        digest = hashlib.sha256(files[name]).hexdigest()
        if not files[name] or manifest["sha256"].get(name) != digest:
            raise ValueError("Invalid MaiIM SDK file: " + name)
    return files


def fetch_sdk(tag, target, cache, get=download):
    tag_pattern = r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?"
    if not re.fullmatch(tag_pattern, tag) or target not in LIBRARIES:
        raise ValueError("Expected a MaiChat release tag and supported target")
    # The file name uses the application version, independent of the SDK ABI.
    # A tag selects one cache entry. Re-verify it even for an offline rebuild.
    name = f"MaiIM-SDK-{tag.removeprefix('v')}-{target}.zip"
    dest = cache / tag / target
    cached = dest.exists()
    if cached:
        checksum = (dest / "sdk.zip.sha256").read_bytes()
        blob = (dest / "sdk.zip").read_bytes()
    else:
        url = f"https://github.com/{REPO}/releases/download/{tag}/{name}"
        checksum = get(url + ".sha256", 512)
        blob = get(url, LIMIT)
    checked = re.fullmatch(r"([0-9a-fA-F]{64}) [ *]" + re.escape(name), checksum.decode("ascii").strip())
    if not checked or hashlib.sha256(blob).hexdigest() != checked[1].lower():
        raise ValueError("MaiIM archive SHA-256 mismatch")
    files = contents(blob, target, tag)
    if not cached:
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
            stage = Path(temp) / "sdk"
            for name_in_zip, data in files.items():
                output = stage / name_in_zip
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(data)
            (stage / "sdk.zip").write_bytes(blob)
            (stage / "sdk.zip.sha256").write_bytes(checksum)
            try:
                stage.rename(dest)
            except OSError:
                # Another build can finish first. Accept only identical SDK files.
                if not dest.is_dir():
                    raise
    if any((dest / key).read_bytes() != data for key, data in files.items()):
        raise ValueError("Modified MaiIM cache: " + str(dest))
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--target", required=True, choices=LIBRARIES)
    args = parser.parse_args()
    cache_dir = Path(__file__).resolve().parents[1] / ".cache" / "maistudio" / "maiim-releases"
    try:
        print(fetch_sdk(args.tag, args.target, cache_dir))
    except HTTPError as error:
        parser.error(f"Cannot download MaiIM {args.tag}/{args.target} (HTTP {error.code}). "
                     "Select a published MaiChat tag that includes both SDK files.")
    except (OSError, ValueError, KeyError, BadZipFile) as error:
        parser.error(f"Cannot load MaiIM {args.tag}/{args.target}: {error}")
