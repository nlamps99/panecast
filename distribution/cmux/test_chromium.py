"""Packaging regressions for the macOS DR2 browser. No downloaded CEF or signing key needed."""
import plistlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from distribution.cmux import package


class ChromiumPackaging(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.app = Path(work.name) / 'cmux DR2.app'
        self.contents = self.app / 'Contents'
        self.frameworks = self.contents / 'Frameworks'
        self.cef = self.frameworks / package.CEF_FRAMEWORK

    @staticmethod
    def write(path, data=b'present'):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def add_runtime(self):
        self.write(self.cef / 'Chromium Embedded Framework')
        for name in ('resources.pak', 'icudtl.dat', 'v8_context_snapshot.arm64.bin', 'en.lproj/locale.pak'):
            self.write(self.cef / 'Resources' / name)
        self.write(self.frameworks / 'libcmux_cef_shim.dylib')
        for suffix in ('', ' (GPU)', ' (Renderer)', ' (Alerts)', ' (Plugin)'):
            name = 'cmux Helper' + suffix
            self.write(self.frameworks / (name + '.app') / 'Contents/MacOS' / name)
        self.write(self.contents / 'Helpers/cmux-remote-browser-host.app/Contents/MacOS/cmux-remote-browser-host')

    def test_browser_ui_alone_is_not_a_runtime(self):
        self.write(self.contents / 'Resources/CmuxNext_CmuxNextBrowser.bundle/Info.plist')
        self.assertFalse(package.has_chromium(self.app))
        missing = package.chromium_runtime_problems(self.app)
        self.assertIn('Frameworks/libcmux_cef_shim.dylib', missing)
        self.assertIn('Frameworks/Chromium Embedded Framework.framework/Chromium Embedded Framework', missing)

    def test_every_runtime_component_is_required_but_extra_languages_are_optional(self):
        self.add_runtime()
        self.assertTrue(package.has_chromium(self.app))
        self.assertEqual(package.chromium_runtime_problems(self.app), [])
        for component in self.contents.rglob('*'):
            if component.is_file():
                with self.subTest(component=component.name):
                    component.write_bytes(b'')
                    self.assertIn(str(component.relative_to(self.contents)), package.chromium_runtime_problems(self.app))
                    component.write_bytes(b'present')

    def test_incompatible_official_build_is_rejected_before_copying(self):
        self.write(self.contents / 'Info.plist', plistlib.dumps({'CMUXCommit': '1234567'}))
        with self.assertRaisesRegex(SystemExit, 'not upstream'):
            package.check_chromium_donor(self.app, 'a' * 40, {})

    def test_pin_checks_architecture_version_and_fork(self):
        pin = dict(cef='159.0.0', version='cef-159.0.0-cmux.2', chromium='159.0.8154.59', fork_ref='abcdef')
        self.write(self.cef / 'Resources/Info.plist', plistlib.dumps({'CFBundleShortVersionString': '159.0.0.1'}))
        self.write(self.cef / 'Chromium Embedded Framework', b'159.0.8154.59 abcdef')
        with patch.object(package.subprocess, 'run') as lipo:
            lipo.return_value.stdout = 'arm64'
            package.verify_chromium_pin(self.app, pin)
            for key in ('cef', 'chromium', 'fork_ref'):
                with self.subTest(key=key), self.assertRaises(SystemExit):
                    package.verify_chromium_pin(self.app, {**pin, key: 'mismatch'})
            lipo.return_value.stdout = 'x86_64'
            with self.assertRaises(SystemExit):
                package.verify_chromium_pin(self.app, pin)
