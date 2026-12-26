"""Exercise the actual remote programs with isolated files, without SSH or COS."""
import ast
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.stage, self.site = root / "staging", root / "site"
        self.stage.mkdir()
        self.site.mkdir()
        (self.site / "index.html").write_bytes(b"previous")
        (self.site / "old.zip").write_bytes(b"old version")

    def publish(self, script, files, arg, success=True):
        src = Path(__file__).parent / script
        remote = next(ast.literal_eval(n.value) for n in ast.parse(src.read_text()).body
                      if isinstance(n, ast.Assign) and ast.unparse(n.targets[0]) == "remote")
        archive = self.stage / ("upload.tar.gz" if script == "publish.py" else "upload.tar")
        with tarfile.open(archive, "w:gz" if archive.suffix == ".gz" else "w") as tar:
            for name, body in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(body)
                tar.addfile(info, io.BytesIO(body))
        result = subprocess.run([sys.executable, "-B", "-", str(self.stage), str(self.site), arg],
                                input=remote, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertEqual(archive.exists(), not success)
        self.assertEqual((self.site / "old.zip").read_bytes(), b"old version")
        return result

    def test_desktop_only_keeps_manifests_and_live_versions(self):
        (self.site / "releases.json").write_bytes(b"{}")
        files = {"releases.json": b"{}", "new.zip": b"new",
                 "SHA256SUMS": (sha(b"new")+"  new.zip\n"+sha(b"old version")+"  old.zip\n").encode()}
        self.publish("publish.py", files, "1")
        self.assertFalse((self.stage / "public/new.zip").exists())
        self.assertEqual((self.site / "new.zip").read_bytes(), b"new")
        self.assertTrue((self.stage / "public/SHA256SUMS").is_file())

    def test_full_publish_cleans_only_after_updating_latest(self):
        files = {"releases.json": b'{"android":{"file":"app.apk"}}',
                 "app.apk": b"apk", "SHA256SUMS": (sha(b"apk")+"  app.apk\n").encode(),
                 "homebrew-tap.git/objects/example": b"object"}
        self.publish("publish.py", files, "0")
        self.assertFalse((self.stage / "public/app.apk").exists())
        self.assertEqual((self.site / "panecast-latest.apk").read_bytes(), b"apk")
        self.assertTrue((self.stage / "public/homebrew-tap.git/objects/example").is_file())

    def test_late_failure_retains_uploaded_files(self):
        files = {"releases.json": b"{}", "app.apk": b"apk",
                 "SHA256SUMS": (sha(b"apk")+"  app.apk\n").encode(),
                 "homebrew-tap.git/objects/example": b"object"}
        self.publish("publish.py", files, "0", success=False)
        self.assertTrue((self.site / "app.apk").is_file())
        self.assertTrue((self.stage / "public/app.apk").is_file())

    def cmux(self, success):
        target = self.site / "cmux"
        target.mkdir()
        (target / "index.html").write_bytes(b"old page")
        (target / "installer").write_bytes(b"installer")
        manifest = {name: {"file":name, "sha256":sha(name.encode()), "size":len(name)}
                    for name in ("dmg", "archive", "source", "installer")}
        files = {"cmux/"+name: name.encode() for name in ("dmg", "archive", "source")}
        files.update({"index.html": b"site", "cmux/index.html": b"new page",
                      "cmux/release.json": json.dumps(dict(manifest, sourceCommit="example")).encode()})
        self.publish("cmux/publish.py", files, sha(b"previous" if success else b"conflict"), success)
        self.assertEqual((target / "installer").read_bytes(), b"installer")
        self.assertEqual((self.stage / "unpacked/cmux/source").exists(), not success)

    def test_cmux_preserves_rollback_copies(self):
        self.cmux(True)
        self.assertEqual((self.site / "cmux/source").read_bytes(), b"source")
        self.assertEqual((self.stage / "previous-index.html").read_bytes(), b"previous")
        self.assertEqual((self.stage / "previous-cmux/index.html").read_bytes(), b"old page")

    def test_cmux_index_conflict_retains_staging(self):
        self.cmux(False)
        self.assertEqual((self.site / "cmux/index.html").read_bytes(), b"old page")

    def test_cmux_cos_release_only_updates_site_metadata(self):
        target = self.site / "cmux"
        target.mkdir()
        (target / "windows.json").write_bytes(b"unchanged")
        (target / "appcast.xml").write_bytes(b"previous feed")
        release = {name: {"file": name, "sha256": sha(name.encode()), "size": len(name)}
                   for name in ("dmg", "archive", "source", "installer")}
        release.update(downloadBase="https://example.com/panecast/cmux", sourceCommit="example")
        files = {"index.html": b"previous", "cmux/index.html": b"page", "cmux/install.sh": b"installer",
                 "cmux/appcast.xml": b"new feed", "cmux/release.json": json.dumps(release).encode()}
        self.publish("cmux/publish.py", files, sha(b"previous"))
        self.assertEqual((self.stage / "previous-cmux/appcast.xml").read_bytes(), b"previous feed")
        self.assertEqual((target / "appcast.xml").read_bytes(), b"new feed")
        self.assertEqual((target / "windows.json").read_bytes(), b"unchanged")
        self.assertEqual({p.name for p in target.iterdir()},
                         {"appcast.xml", "index.html", "install.sh", "release.json", "windows.json"})
