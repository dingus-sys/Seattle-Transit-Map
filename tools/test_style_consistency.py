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


def declarations(prop_re):
    text = re.sub(r"/\*.*?\*/", "", CSS, flags=re.S)
    for m in re.finditer(rf"(?<![\w-])({prop_re})\s*:\s*([^;{{}}]+)", text):
        yield m.group(1), " ".join(m.group(2).replace("!important", "").split()), text.count("\n", 0, m.start()) + 1


class Scales(unittest.TestCase):
    # Radii and timings come from the :root scale (--r-*, --t-*), so cards, chips and buttons
    # round and move alike. Hairline decorations (4px and under) and these deliberate shapes
    # are the only literal values.
    RADIUS_OK = {"0", "50%", "inherit", "22px", "11px"}   # map popup glass; 38px icon tile

    def test_radii_use_the_scale(self):
        bad = []
        for prop, val, ln in declarations(r"border(?:-(?:top|bottom)-(?:left|right))?-radius"):
            if val.startswith(":"):
                continue
            for v in val.split():
                if v.startswith("var(--r-") or v in self.RADIUS_OK:
                    continue
                if re.fullmatch(r"[0-9.]+px", v) and float(v[:-2]) <= 4:
                    continue
                bad.append(f"line {ln}: {prop}: {val}")
        self.assertEqual(bad, [], "use a --r-* variable from :root (see docs/STYLE.md)")

    def test_short_timings_use_the_scale(self):
        # .12-.26s are the interface's own speeds; longer values are specific animations.
        bad = [f"line {ln}: {prop}: {val}" for prop, val, ln in declarations(r"transition(?:-duration)?|animation(?:-duration)?")
               if re.search(r"(?<![\w.-])(0?\.1[0-9]?|0?\.2[0-9]?)s(?![\w-])", val)]
        self.assertEqual(bad, [], "use --t-press/--t-fast/--t-base/--t-slow (see docs/STYLE.md)")


if __name__ == "__main__":
    unittest.main()
