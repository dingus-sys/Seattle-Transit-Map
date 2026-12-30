"""Names as a rider would write them, and an agency's sign split into where a bus goes and the way there.

    Splitter(signs, places).split("Ballard Wallingford") -> ("Ballard", "Wallingford")

King County Metro runs the two together. The splitter learns names from the data: signs that are only a destination,
names of stops and stations, and halves that turn up in several signs with different neighbors. When it isn't sure it
doesn't split, and says so in `unsure`.
"""
import collections, re

AIMS = {"downtown", "north", "south", "east", "west", "n", "s", "e", "w", "ne", "nw", "se", "sw", "central", "university", "upper", "lower", "mount", "lake", "the", "and", "of"}   # words that need the next one
COMPASS = {"north", "south", "east", "west", "n", "s", "e", "w", "ne", "nw", "se", "sw"}
PLACES = ("transit center", "park & ride", "p&r", "station", "tc")                                    # a name that ends like this is complete
PARTS = {"station", "center", "p&r", "tc", "district", "park", "terminal", "way", "college", "city", "island", "hill", "point"}
SERVICE = re.compile(r"\b(express|special|shuttle|only|water taxi)$", re.I)


def at_station(stop, station):
    """How well a stop's name says it stands at a station: 0 the same name, 1 more than it ("Mountlake Terrace Fwy Station"), 2 part of it ("Bellevue TC" at Bellevue Downtown), or None. Only names with "station" or "transit center" in them count: "Bellevue Way" is a street."""
    plain = lambda s: {w for w in re.findall(r"[a-z0-9]+", s.lower().replace("int'l", "international").replace("int’l", "international"))} - {"station", "transit", "center", "tc"}
    want = plain(station); best = None
    for part in re.split(r" [&/-] ", stop):
        if not re.search(r"\bstation\b|\btransit center\b|\btc\b", part.lower()): continue
        own = plain(part)
        if own and own == want: return 0
        if own and (own < want or want < own): best = min(best or 2, 1 if want < own else 2)
    return best


def tidy(name):
    s = re.sub(r"\s+", " ", name or "").strip(); letters = [c for c in s if c.isalpha()]
    if len(letters) > 4 and all(c.isupper() for c in letters): s = " ".join(w.capitalize() if len(w) > 2 else w for w in s.split())
    s = re.sub(r"(?<![\w'])(Ne|Nw|Se|Sw)(?!\w)", lambda m: m[0].upper(), s); s = re.sub(r"(?<=\w )(Of|And|The)(?= \w)", lambda m: m[0].lower() if m[0] != "The" else m[0], s)
    s = re.sub(r"\s*\[[nsew]b\]$", "", s); s = re.sub(r"\bU-District\b", "U District", s); s = re.sub(r"\b(Children|Women|Men|Veteran)s\b(?=\s+(Hospital|Center|Museum|Home|Medical))", r"\1’s", s)
    return re.sub(r"\bSea Tac\b", "SeaTac", s)


class Splitter:
    def __init__(self, signs, places, pairs=()):
        """pairs: (sign, the shorter sign it turns into on the way): what is left out then is the way there, for certain."""
        self.signs = {self.key(s) for s in signs if not re.search(r"\bvia\b", s, re.I)}; self.places = {self.key(p) for p in places}; self.unsure = collections.Counter()
        before, after = collections.defaultdict(set), collections.defaultdict(set)
        for s in self.signs:
            w = s.split()
            for i in range(1, len(w)): after[" ".join(w[:i])].add(w[i]); before[" ".join(w[i:])].add(w[i - 1])
        self.sure = {}
        for long, short in pairs:
            a, b = tidy(long), tidy(short)
            if a.lower().startswith(b.lower() + " ") and len(b) > 3 and not re.match(r"via\b", a[len(b) + 1:], re.I): self.sure[a.lower()] = (a[:len(b)], a[len(b) + 1:])
        self.leads = {k: len(v) for k, v in after.items()}
        self.halves = {k for d in (after, before) for k, v in d.items() if len(v) >= 2 and k.split()[-1] not in AIMS and k not in PARTS and not k.isdigit()}

    @staticmethod
    def key(s): return tidy(s).lower().replace("park and ride", "p&r").replace("park & ride", "p&r")

    def known(self, k):
        w = k.split()
        if k in PARTS or k in AIMS or SERVICE.search(k): return False
        if k in self.signs or k in self.places or k in self.halves: return True
        if w[-1] in COMPASS and " ".join(w[:-1]) in self.signs | self.places: return True             # "Seattle Center W"
        return w[0] in COMPASS and len(w) > 2 and " ".join(w[1:]) in self.signs | self.places | self.halves or w[-1] in ("station", "p&r") and len(w) > 1 and " ".join(w[:-1]) in self.signs | self.places | self.halves

    def split(self, sign, short=None):
        s = tidy(sign)
        if short and s.lower().startswith(short.lower() + " "): s = s[len(short) + 1:]                # "578 Seattle", not "22nd Ave"
        s = re.sub(r"^to (?=\S)", "", s, flags=re.I)
        if m := re.match(r"(.+?) via (.+)", s, re.I): return m[1], m[2]
        if s.lower() in self.sure: return self.sure[s.lower()]
        words, k = s.split(), self.key(s); ks = k.split()
        if k in self.places or len(ks) < 2 or SERVICE.search(k): return s, None
        best = None
        for i in range(1, len(ks)):
            a, b = " ".join(ks[:i]), " ".join(ks[i:])
            open_end = ks[i - 1] in AIMS and not (ks[i - 1] == "university" and i > 1)                # "Downtown ..." needs its next word
            if open_end and not self.known(a) or b in PARTS or b.split()[0] in ("station", "p&r", "center", "st", "ave", "way", "rd"): continue
            if b.startswith(a + " ") and len(ks) > 2: return self.cut(s, i)[1], None                  # "Mount Baker Mount Baker Transit Center"
            ka, kb = self.known(a), self.known(b)
            if not (ka and kb or kb and not open_end or i > 1 and a.endswith(PLACES) or a in self.signs and i > 1 and self.leads.get(a, 0) >= 4): continue
            rank = (ka + kb, ks[i - 1] not in COMPASS, i)                                               # "Sand Point, East Green Lake", not "Sand Point East, Green Lake"
            if best is None or rank > best[0]: best = (rank, i)
        if best: return self.cut(s, best[1])
        self.unsure[s] += 1; return s, None

    def cut(self, s, i):
        """The sign's own spelling, cut after the i-th word of its key ("Park & Ride" is one word there)."""
        words = re.sub(r"\bPark (&|and) Ride\b", lambda m: m[0].replace(" ", "\0"), s, flags=re.I).split(" "); return tuple(" ".join(w).replace("\0", " ") for w in (words[:i], words[i:]))


def called(label, name, kind):
    """What riders call a line whose number says nothing, or the wrong thing: (label, name). A number on the water reads as a bus."""
    if kind == "monorail": return "Monorail", name
    if kind == "watertaxi": return "Water taxi", name
    foot = re.fullmatch(r"Kitsap Transit fast ferry: (.+) Foot Ferry", name)                         # small boats across Sinclair Inlet, not the fast ones to Seattle
    return ("Foot ferry", f"Kitsap Transit foot ferry: Bremerton – {foot[1]}") if foot else (label, name)
