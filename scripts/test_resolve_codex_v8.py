"""Exercise V8 selection with local fixtures, without downloading or linking V8."""

import hashlib
import io
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


class V8ResolutionTest(unittest.TestCase):
    def setUp(self):
        self.resolver = runpy.run_path(str(Path(__file__).with_name("resolve-codex-v8-env.py")))

    def test_untrusted_download_cannot_replace_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "binding.rs"
            path.write_bytes(b"previous")
            digest = hashlib.sha256(b"expected").hexdigest()
            with patch("urllib.request.urlopen") as fetch:
                fetch.return_value = io.BytesIO(b"corrupt")
                with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                    self.resolver["ensure_verified"](path, digest, "https://example.invalid")
                self.assertEqual(path.read_bytes(), b"previous")
                fetch.return_value = io.BytesIO(b"expected")
                self.resolver["ensure_verified"](path, digest, "https://example.invalid")
                self.assertEqual(path.read_bytes(), b"expected")
                self.resolver["ensure_verified"](path, digest, "https://example.invalid")
                self.assertEqual(fetch.call_count, 2)

    def test_explicit_pair_must_match_both_pins(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "archive"
            binding = Path(directory) / "binding"
            env = {"RUSTY_V8_ARCHIVE": str(archive), "RUSTY_V8_SRC_BINDING_PATH": str(binding)}
            for file in (archive, binding):
                file.write_bytes(b"valid")
            digest = hashlib.sha256(b"valid").hexdigest()
            with patch.dict(os.environ, env, clear=True):
                for invalid in (archive, binding):
                    invalid.write_bytes(b"wrong")
                    with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                        self.resolver["verified_pair"](Path(directory), "1.0", {"archive": digest, "binding": digest})
                    invalid.write_bytes(b"valid")
                result = self.resolver["verified_pair"](
                    Path(directory), "1.0", {"archive": digest, "binding": digest}
                )
                self.assertEqual(result["RUSTY_V8_ARCHIVE_SHA256"], digest)


if __name__ == "__main__":
    unittest.main()
