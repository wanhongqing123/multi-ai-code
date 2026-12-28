"""Release layout and cache regression tests. No requests leave this process."""
import hashlib
import io
import json
from pathlib import Path
import runpy
import tempfile
import unittest
import zipfile

sdk = runpy.run_path(str(Path(__file__).with_name("fetch-maiim.py")))
fetch_sdk = sdk["fetch_sdk"]
TAG = "v9.8.7"


def release(target, **changes):
    platform, arch = target.split("-")
    library = sdk["LIBRARIES"][target]
    name = f"MaiIM-SDK-9.8.7-{target}.zip"
    files = {"include/MaiIM.h": b"header", library: b"static",
             "LICENSE.MaiChat": b"license", "LICENSE.nlohmann-json": b"license"}
    manifest = dict(name="MaiIM", release_tag=TAG, version="7.1.19", abi=1, platform=platform,
                    session_transports=["quic", "tls", "wss"],
                    session_system_links=["CoreFoundation", "SystemConfiguration"] if platform == "darwin"
                    else ["ws2_32", "crypt32", "advapi32", "user32", "bcrypt", "iphlpapi", "normaliz", "winmm"],
                    target=target, arch=arch, commit="a" * 40, header="include/MaiIM.h", library=library,
                    sha256={path: hashlib.sha256(data).hexdigest() for path, data in files.items()})
    manifest.update(changes)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        for key, value in files.items():
            archive.writestr(key, value)
    blob = buf.getvalue()
    url = f"https://github.com/wanhongqing123/MaiChat/releases/download/{TAG}/{name}"
    return {url: blob, url + ".sha256": f"{hashlib.sha256(blob).hexdigest()}  {name}\n".encode()}


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.cache = Path(root.name)

    def test_both_targets_and_offline_cache(self):
        for target, library in sdk["LIBRARIES"].items():
            assets = release(target)
            path = fetch_sdk(TAG, target, self.cache, lambda url, limit: assets.pop(url))
            self.assertFalse(assets)
            self.assertTrue((path / library).is_file())
            self.assertEqual(fetch_sdk(TAG, target, self.cache, self.fail), path)
            (path / library).write_bytes(b"modified")
            with self.assertRaisesRegex(ValueError, "Modified"):
                fetch_sdk(TAG, target, self.cache, self.fail)

    def test_bad_release_never_becomes_a_cache_hit(self):
        target = "darwin-arm64"
        for changes in [{"release_tag": "v9.8.6"}, {"abi": 2}, {"arch": "x64"}, {"sha256": {}},
                        {"session_transports": None}, {"session_system_links": []}]:
            assets = release(target, **changes)
            with self.assertRaises(ValueError):
                fetch_sdk(TAG, target, self.cache, lambda url, limit: assets[url])
        assets = release(target)
        assets[next(iter(assets))] += b"changed"
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            fetch_sdk(TAG, target, self.cache, lambda url, limit: assets[url])
        self.assertFalse((self.cache / TAG / target).exists())

    def test_invalid_selector_never_requests_an_asset(self):
        for tag in ("", "../other", "latest", "v1.0.0#other"):
            with self.assertRaises(ValueError):
                fetch_sdk(tag, "darwin-arm64", self.cache, self.fail)


if __name__ == "__main__":
    unittest.main()
