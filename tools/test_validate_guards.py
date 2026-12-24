"""validate_data.py must refuse data that is missing, not only data that is wrong: an empty network, a
network whose lines are drawn nowhere, and a station without a place. Runs it on changed copies."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Guards(unittest.TestCase):
    def run_on(self, name, change):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "tools"))
            os.makedirs(os.path.join(tmp, "site"))
            shutil.copy(os.path.join(ROOT, "tools", "validate_data.py"), os.path.join(tmp, "tools"))
            os.symlink(os.path.join(ROOT, "pipeline"), os.path.join(tmp, "pipeline"))
            shutil.copytree(os.path.join(ROOT, "site", "data"), os.path.join(tmp, "site", "data"))
            if name:
                path = os.path.join(tmp, "site", "data", name)
                with open(path) as fh:
                    data = json.load(fh)
                change(data)
                with open(path, "w") as fh:
                    json.dump(data, fh)
            r = subprocess.run([sys.executable, "tools/validate_data.py"], cwd=tmp, capture_output=True, text=True)
            return r.returncode, r.stdout + r.stderr

    def test_as_built(self):
        code, out = self.run_on(None, None)
        self.assertEqual(code, 0, out[-600:])

    def test_empty_network(self):
        code, out = self.run_on("network.json", lambda d: d.update(lines=[], edges=[]))
        self.assertNotEqual(code, 0)
        self.assertIn("Network too small", out)

    def test_lines_drawn_nowhere(self):
        code, out = self.run_on("network.json", lambda d: [e.update(l=e["l"][:0]) for e in d["edges"]])
        self.assertNotEqual(code, 0)
        self.assertIn("are drawn on any street", out)

    def test_station_without_a_place(self):
        code, out = self.run_on("stops.json", lambda d: d["stations"][0].pop("lat"))
        self.assertNotEqual(code, 0)
        self.assertIn("without a place", out)


if __name__ == "__main__":
    unittest.main()
