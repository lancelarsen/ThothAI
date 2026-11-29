"""Regression checks for platform selection and bootstrap archive containment."""
import importlib.util
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile


SOURCE = Path(__file__).resolve().parents[1] / "skills/thoth/scripts/bootstrap.py"
SPEC = importlib.util.spec_from_file_location("thoth_bootstrap", SOURCE)
bootstrap = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bootstrap)


class BootstrapTests(unittest.TestCase):
    def test_supported_architecture_aliases(self):
        for system, expected in [("Windows", "win"), ("Darwin", "darwin"), ("Linux", "linux")]:
            for machine, architecture in [("AMD64", "x64"), ("x86_64", "x64"), ("arm64", "arm64"), ("aarch64", "arm64")]:
                self.assertEqual(bootstrap.platform_target(system, machine), (expected, architecture))
        with self.assertRaisesRegex(ValueError, "compatible helper runtime"):
            bootstrap.platform_target("Unknown", "x64")

    def test_cache_locations_and_relative_xdg_refusal(self):
        home = Path(tempfile.gettempdir()) / "test-home"
        self.assertEqual(bootstrap.default_cache("Darwin", {}, home), home / "Library/Application Support/Thoth")
        self.assertEqual(bootstrap.default_cache("Linux", {}, home), home / ".local/share/thoth")
        with self.assertRaisesRegex(ValueError, "absolute"):
            bootstrap.default_cache("Linux", {"XDG_DATA_HOME": "relative"}, home)

    def test_zip_traversal_is_rejected_before_extraction(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "bad.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("valid.txt", "safe")
                zipped.writestr("../outside.txt", "escape")
            with self.assertRaisesRegex(ValueError, "unsafe member"):
                bootstrap.extract_archive(archive, root / "output")
            self.assertFalse((root / "outside.txt").exists())
            self.assertFalse((root / "output/valid.txt").exists())

    def test_tar_preserves_executable_and_skips_unused_links(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "node.tar.gz"
            with tarfile.open(archive, "w:gz") as packed:
                executable = tarfile.TarInfo("runtime/bin/node")
                executable.mode = 0o755
                executable.size = 4
                packed.addfile(executable, io.BytesIO(b"node"))
                link = tarfile.TarInfo("runtime/bin/npm")
                link.type = tarfile.SYMTYPE
                link.linkname = "../lib/npm-cli.js"
                packed.addfile(link)
            bootstrap.extract_archive(archive, root / "output")
            executable_path = root / "output/runtime/bin/node"
            self.assertEqual(executable_path.read_bytes(), b"node")
            self.assertFalse((root / "output/runtime/bin/npm").exists())
            if os.name != "nt":
                self.assertEqual(executable_path.stat().st_mode & 0o777, 0o755)

    def test_tar_escape_and_special_file_refused(self):
        for name, kind in [("../outside", tarfile.REGTYPE), ("/outside", tarfile.REGTYPE), ("pipe", tarfile.FIFOTYPE)]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                archive = root / "bad.tar"
                with tarfile.open(archive, "w") as packed:
                    member = tarfile.TarInfo(name)
                    member.type = kind
                    packed.addfile(member)
                with self.assertRaises(ValueError):
                    bootstrap.extract_archive(archive, root / "output")
                self.assertFalse((root / "outside").exists())

    def test_checksum_requires_exact_archive_name(self):
        response = io.BytesIO(("a" * 64 + "  node-v24.22.3-linux-arm64.tar.gz\n").encode())
        with patch.object(bootstrap.urllib.request, "urlopen", return_value=response):
            url, expected = bootstrap.node_archive("linux", "arm64")
        self.assertEqual(expected, "a" * 64)
        self.assertTrue(url.endswith("node-v24.22.3-linux-arm64.tar.gz"))
        with patch.object(bootstrap.urllib.request, "urlopen", return_value=io.BytesIO(b"bad  different.tar.gz\n")):
            with self.assertRaisesRegex(ValueError, "checksum is unavailable"):
                bootstrap.node_archive("darwin", "arm64")

    def test_source_snapshot_omits_disposable_outputs_and_preserves_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source"
            source.mkdir()
            (source / "package.json").write_text("{}")
            (source / "dist").mkdir()
            (source / "dist/generated.js").write_text("discard")
            observed = bootstrap.source_identity(source)
            copied = bootstrap.source_snapshot(source, root / "snapshot")
            self.assertEqual(bootstrap.source_identity(copied), observed)
            self.assertFalse((copied / "dist").exists())
            (source / "package.json").write_text('{"changed":true}')
            self.assertNotEqual(bootstrap.source_identity(source), observed)


if __name__ == "__main__":
    unittest.main()
