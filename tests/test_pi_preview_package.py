import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools import build_desktop


class PreviewPackageTests(unittest.TestCase):
    def test_regular_package_does_not_include_node_or_pi(self):
        with patch.dict(os.environ, {"HALO_BUILD_PI_PREVIEW": "0"}), \
                patch.object(build_desktop.shutil, "which", side_effect=AssertionError("Normal builds must not look up Node")):
            self.assertEqual(build_desktop.pi_preview_args(), ([], []))

    def test_preview_packages_pinned_modules_with_node_and_notices(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            node = root / "node.exe"
            node.touch()
            license_path = root / "LICENSE"
            license_path.write_text("Fixture Node license", encoding="utf-8")
            module = root / "tools" / "pi-harness" / "node_modules" / "@earendil-works" / "pi-agent-core"
            module.mkdir(parents=True)
            (module / "package.json").write_text('{"version":"1.9.0"}', encoding="utf-8")
            (root / "tools" / "pi-harness" / "PI-LICENSE").write_text("Fixture upstream Pi license", encoding="utf-8")
            (module / "LICENSE").write_text("Fixture Pi license", encoding="utf-8")
            with patch.dict(os.environ, {"HALO_BUILD_PI_PREVIEW": "1"}), \
                    patch.object(build_desktop, "ROOT", root), \
                    patch.object(build_desktop.shutil, "which", return_value=str(node)):
                args, notices = build_desktop.pi_preview_args()
                self.assertIn(f"{node.resolve()};tools/pi-harness", args)
                self.assertTrue(any("edit-document.mjs" in arg for arg in args))
                self.assertTrue(any("run-agent.mjs" in arg for arg in args))
                self.assertIn(f"{root / 'tools' / 'pi-harness' / 'agent.mjs'};tools/pi-harness", args)
                self.assertIn("Fixture Node license", notices)
                self.assertIn("Fixture Pi license", notices)
                self.assertIn("Fixture upstream Pi license", notices)
                self.assertTrue(any("pi-agent-core" in entry for entry in notices))
                license_path.unlink()
                with self.assertRaisesRegex(SystemExit, "distribution license"):
                    build_desktop.pi_preview_args()
