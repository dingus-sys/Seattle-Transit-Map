"""Style rules for web/app.css that keep the page one consistent product (see docs/STYLE.md).

Run: python3 -m unittest tools/test_style_consistency.py
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSS = open(os.path.join(ROOT, "web", "app.css"), encoding="utf-8").read()


def rules():
    """(selector, line) for every rule, comments removed."""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group().count("\n"), CSS, flags=re.S)
    for m in re.finditer(r"([^{}]+)\{", text):
        sel = " ".join(m.group(1).split())
        yield sel, text.count("\n", 0, m.start(1)) + 1 + (len(m.group(1)) - len(m.group(1).lstrip("\n")))


class DarkMode(unittest.TestCase):
    def test_components_follow_the_resolved_theme(self):
        # data-theme is the user's choice ("dark", "light" or absent for Auto); data-dark is what is
        # showing. A component keyed on data-theme="dark" stays light under Auto on a dark system
        # (Dec 17: the live ETA, live waves and "stay on" pill did). Only the :root colour blocks
        # may read data-theme / prefers-color-scheme, because they must apply before app.js runs.
        bad = [f"line {ln}: {sel}" for sel, ln in rules()
               if "data-theme" in sel and sel not in (':root:not([data-theme="light"])', ':root[data-theme="dark"]')]
        self.assertEqual(bad, [], "use :root[data-dark=\"1\"] (or a shared colour variable) instead")

    def test_media_dark_only_sets_root_colours(self):
        blocks = re.findall(r"@media \(prefers-color-scheme: dark\)\s*\{(.*?)\n\}", CSS, flags=re.S)
        for body in blocks:
            sels = [" ".join(s.split()) for s in re.findall(r"([^{}]+)\{", body)]
            self.assertEqual(sels, [':root:not([data-theme="light"])'], sels)


if __name__ == "__main__":
    unittest.main()
