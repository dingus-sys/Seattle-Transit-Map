"""Build/credential regression tests with dummy values only: python3 -m unittest discover -s tools -p 'test_*.py'."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
import build_site
import config


class BuildTests(unittest.TestCase):
    def test_ribbon_renderer_ships_in_website_and_inline_preview(self):
        page = (Path(config.ROOT) / 'web' / 'page.html').read_text()
        with tempfile.TemporaryDirectory() as directory, patch.object(build_site, 'SITE', directory):
            html = build_site.build_website(page, 'styles', 'app', 'geometry', 'ribbons', [], False)
            # one file for the page and the layout worker: ribbons first, then the engine
            self.assertEqual((Path(directory) / 'geom.js').read_text(), 'ribbons\ngeometry')
            self.assertFalse((Path(directory) / 'ribbons.js').exists())
            self.assertIn('<script id="geom-src" src="geom.js?v=', html)
            self.assertNotIn('ribbons-src', html)
            self.assertNotIn('/*RIBBONS_JS*/', html)
        with patch.object(build_site, 'maplibre_css', return_value='map styles'):
            inline = build_site.build_artifact(page, 'styles', 'app', 'geometry', 'ribbons', [])
            self.assertIn('<script id="ribbons-src">ribbons</script>', inline)

    def test_visitor_counter_is_off_without_a_token_and_only_on_the_real_address(self):
        page = (Path(config.ROOT) / 'web' / 'page.html').read_text()
        token = '0123456789abcdef' * 2
        for value, counted in (('', False), (token, True)):
            with tempfile.TemporaryDirectory() as directory, patch.object(build_site, 'SITE', directory), \
                    patch.dict(os.environ, {'WEB_ANALYTICS_TOKEN': value}), patch.object(config, 'WEB_ANALYTICS_TOKEN', ''):
                html = build_site.build_website(page, 'styles', 'app', 'geometry', 'ribbons', [], False)
            self.assertEqual('cloudflareinsights' in html, counted)
            self.assertEqual(token in html, counted)
        self.assertIn('location.hostname === "dingus-sys.github.io"', html)
        self.assertLess(html.index('ATLAS_COUNTED'), html.index('src="app.js'))
        with patch.dict(os.environ, {'WEB_ANALYTICS_TOKEN': '"><script>'}), self.assertRaises(SystemExit):
            config.analytics_token()

    def test_share_picture_is_the_size_the_page_says(self):
        from PIL import Image
        page = (Path(config.ROOT) / 'web' / 'page.html').read_text()
        with Image.open(Path(config.ROOT) / 'web' / 'share.jpg') as picture:
            for side, size in zip(('width', 'height'), picture.size):
                self.assertIn(f'og:image:{side}" content="{size}"', page)
        self.assertIn('og:image" content="__SITE_URL__share.jpg"', page)
        self.assertTrue(config.SITE_URL.startswith('https://') and config.SITE_URL.endswith('/'))

    def test_comment_lines_are_dropped_and_nothing_else(self):
        js = "a();\n  // why\nb('// not a comment'); // kept\n\n//x\nc();"
        self.assertEqual(build_site.without_comment_lines(js), "a();\n\nb('// not a comment'); // kept\n\n\nc();")
        node = shutil.which("node")
        if not node:
            self.skipTest("node is not installed")
        # in a comment "${(}" means nothing; in a template literal it is a syntax error
        with tempfile.TemporaryDirectory() as directory:
            for name in ("app.js", "geom.js", "ribbons.js"):
                text = (Path(config.ROOT) / "web" / name).read_text()
                probe = Path(directory) / name
                probe.write_text(re.sub(r"^[ \t]*//.*$", "// ${(}", text, flags=re.M))
                self.assertGreater(probe.read_text().count("// ${(}"), 0)
                done = subprocess.run([node, "--check", str(probe)], capture_output=True, text=True)
                self.assertEqual(done.returncode, 0, f"{name}: a line starting with // is inside a template literal\n{done.stderr[:400]}")

    def test_existing_repository_secret_names(self):
        with patch.dict(os.environ, {"WSP_KEY": "ferry-example", "WSDOT_KEY": "road-example"}, clear=True):
            self.assertEqual(config.wsf_code(), "ferry-example")
            self.assertEqual(config.wsdot_code(), "road-example")

    def test_explicit_ferry_code_takes_precedence(self):
        with patch.dict(os.environ, {"WSF_ACCESS_CODE": "explicit-example", "WSDOT_KEY": "shared-example"}, clear=True):
            self.assertEqual(config.wsf_code(), "explicit-example")

    def test_keyless_build_does_not_read_credentials(self):
        with patch.object(build_site, "oba_key", side_effect=AssertionError("must not read key")), patch.object(build_site, "wsf_code", side_effect=AssertionError("must not read key")), patch.object(build_site, "wsdot_code", side_effect=AssertionError("must not read key")):
            result = build_site.live_js(False)
            self.assertIn(build_site.KEY_PLACEHOLDER, result)
            self.assertIn(build_site.WSF_PLACEHOLDER, result)
            self.assertIn(build_site.WSDOT_PLACEHOLDER, result)

    def test_keys_are_json_encoded_and_cannot_close_script(self):
        dummy = 'example/with&special"characters</script>'
        with patch.dict(os.environ, {"OBA_API_KEY": dummy, "WSDOT_KEY": dummy}, clear=True), \
                patch.object(build_site, "live_proxy", return_value=""):
            result = build_site.live_js(True)
            self.assertNotIn("</script>", result)
            decoded = json.loads(result.split(" = ", 1)[1][:-1])
            self.assertEqual(decoded["key"], dummy)
            self.assertEqual(decoded["wsdot"]["code"], dummy)

    def test_live_proxy_keeps_every_key_out_of_the_page(self):
        secret = "real-key-that-must-not-ship"
        env = {"OBA_API_KEY": secret, "WSDOT_KEY": secret, "WSF_ACCESS_CODE": secret}
        with patch.dict(os.environ, env, clear=True), \
                patch.object(build_site, "live_proxy", return_value="https://proxy.example"):
            result = build_site.live_js(True)
        self.assertNotIn(secret, result)
        self.assertEqual(json.loads(result.split(" = ", 1)[1][:-1])["proxy"], "https://proxy.example")


if __name__ == "__main__":
    unittest.main()
