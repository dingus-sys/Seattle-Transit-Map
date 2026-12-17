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


def _lum(h):
    h = h.lstrip("#")
    h = "".join(c * 2 for c in h) if len(h) == 3 else h[:6]
    ch = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    ch = [c / 12.92 if c <= .03928 else ((c + .055) / 1.055) ** 2.4 for c in ch]
    return .2126 * ch[0] + .7152 * ch[1] + .0722 * ch[2]


def contrast(a, b):
    hi, lo = sorted((_lum(a), _lum(b)), reverse=True)
    return (hi + .05) / (lo + .05)


class DarkContrast(unittest.TestCase):
    def test_light_only_text_reads_on_the_dark_panel(self):
        # A hard-coded text colour with no dark rule shows as-is on the dark panel (#15171c).
        # Dec 17: the timetable's stop, change and notice alerts were 1.6-2.9:1 there.
        text = re.sub(r"/\*.*?\*/", "", CSS, flags=re.S)
        rules = [(m.group(1).strip(), m.group(2), text.count("\n", 0, m.start()) + 1)
                 for m in re.finditer(r"([^{}@]+)\{([^{}]*)\}", text)]
        dark = set()
        for sel, body, _ in rules:
            if 'data-dark="1"' in sel:
                dark |= {re.sub(r'^(:root)?\[data-dark="1"\]\s*', "", p.strip()) for p in sel.split(",")}
        bad = []
        for sel, body, ln in rules:
            if "data-dark" in sel or "data-theme" in sel or sel.startswith(":root"):
                continue
            m = re.search(r"(?<![-\w])color:\s*(#[0-9a-fA-F]{3,6})\b", body)
            if not m or re.search(r"background(?:-color)?:\s*#", body):
                continue  # no literal colour, or it brings its own solid background
            if all(p.strip() in dark for p in sel.split(",")):
                continue
            if contrast(m.group(1), "#15171c") < 3:
                bad.append(f"line {ln}: {sel[:60]} {m.group(1)}")
        self.assertEqual(bad, [], "use a theme variable or add a :root[data-dark=\"1\"] rule")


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
