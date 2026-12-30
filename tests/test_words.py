"""Agencies' signs run the destination and the way there together. These are real signs."""
import json, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from maker.words import at_station, called, Splitter, tidy

SIGNS = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "signs.json")))   # every King County Metro sign of December 2026, and names of stops and stations
PAIRS = {
    "Ballard Wallingford": ("Ballard", "Wallingford"),
    "Downtown Seattle Ballard": ("Downtown Seattle", "Ballard"),
    "Burien Transit Center Via SR-509": ("Burien Transit Center", "SR-509"),
    "Mount Baker Mount Baker Transit Center": ("Mount Baker Transit Center", None),
    "University Of Washington Medical Center Wallingford": ("University of Washington Medical Center", "Wallingford"),
    "Kent Des Moines Station Highline College": ("Kent Des Moines Station", "Highline College"),
    "Northgate Station Roosevelt Station": ("Northgate Station", "Roosevelt Station"),
    "University District Lake City": ("University District", "Lake City"),
    "Shoreline South 148th St Station Lake City": ("Shoreline South 148th St Station", "Lake City"),
    "To Bainbridge Island": ("Bainbridge Island", None),
    "Lynnwood City Center Station": ("Lynnwood City Center Station", None),
    "Downtown Kent": ("Downtown Kent", None), "South Bellevue Station": ("South Bellevue Station", None), "Federal Way Express": ("Federal Way Express", None),
    "Lake City Northgate": ("Lake City", "Northgate"), "West Seattle Alaska Junction": ("West Seattle", "Alaska Junction"), "Kent East Hill": ("Kent East Hill", None), "Renton Highlands": ("Renton Highlands", None),
    "Shoreline North 185th St Station NW Hospital": ("Shoreline North 185th St Station", "NW Hospital"), "Shorewood White Center": ("Shorewood", "White Center"),
    "Seattle Pacific University Downtown Seattle": ("Seattle Pacific University", "Downtown Seattle"), "Avondale Bear Creek P&R": ("Avondale", "Bear Creek P&R"), "Kinnear Seattle Center W": ("Kinnear", "Seattle Center W"),
    "Black Diamond": ("Black Diamond", None), "Sunset Hill": ("Sunset Hill", None), "West Magnolia": ("West Magnolia", None),
    "UW Bothell/Cascadia College": ("UW Bothell/Cascadia College", None), "International District Chinatown Station": ("International District Chinatown Station", None),
}


class Words(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.s = Splitter(SIGNS["signs"], SIGNS["places"])
    def test_real_signs(self):
        for sign, want in PAIRS.items():
            with self.subTest(sign): self.assertEqual(self.s.split(sign), want)
    def test_the_line_number_in_front_goes(self): self.assertEqual(self.s.split("578 Seattle via Federal Way", "578"), ("Seattle", "Federal Way")); self.assertEqual(self.s.split("1 Fairhaven", "1"), ("Fairhaven", None))
    def test_a_street_number_stays(self): self.assertEqual(self.s.split("22nd Ave via Golf Club Rd", "22"), ("22nd Ave", "Golf Club Rd"))
    def test_nothing_is_lost(self):
        for sign in SIGNS["signs"]:
            to, via = self.s.split(sign); kept = {w.lower() for w in f"{to} {via or ''}".split()}
            self.assertLessEqual({w.lower() for w in tidy(sign).split()} - {"via", "to"}, kept, sign)
    def test_a_sign_that_gets_shorter_on_the_way_shows_where_to_cut(self):
        s = Splitter(SIGNS["signs"], SIGNS["places"], [("Othello Station N Beacon Hill", "Othello Station"), ("Renton Newcastle", "Renton"), ("Downtown Seattle Via E Madison St", "Downtown Seattle")])
        self.assertEqual(s.split("Othello Station N Beacon Hill"), ("Othello Station", "N Beacon Hill")); self.assertEqual(s.split("Renton Newcastle"), ("Renton", "Newcastle")); self.assertEqual(s.split("Downtown Seattle Via E Madison St"), ("Downtown Seattle", "E Madison St"))
    def test_names_of_places_in_the_lines_own_names_help(self):
        s = Splitter(SIGNS["signs"], [*SIGNS["places"], "Bitter Lake", "Sand Point", "Green Lake"]); self.assertEqual(s.split("Bitter Lake Pinehurst Station"), ("Bitter Lake", "Pinehurst Station")); self.assertEqual(s.split("Sand Point East Green Lake"), ("Sand Point", "East Green Lake"))
    def test_the_buses_at_a_station(self):
        for stop, station, fit in [("Roosevelt Station", "Roosevelt", 0), ("Tukwila International Blvd Station", "Tukwila Int'l Blvd", 0), ("Rainier Ave S & Mount Baker Transit Center", "Mount Baker", 0), ("Auburn Transit Center", "Auburn Station", 0), ("Mountlake Terrace Fwy Station", "Mountlake Terrace", 1), ("SeaTac Station", "SeaTac/Airport", 2), ("Bellevue TC", "Bellevue Downtown", 2),
                                   ("Bellevue Way NE & NE 4th St", "Bellevue Downtown", None), ("South Bellevue Station", "Bellevue Downtown", None), ("Rainier Ave S & S Mount Baker Blvd", "Mount Baker", None), ("Transit Center", "Mount Baker", None)]: self.assertEqual(at_station(stop, station), fit, stop)
    def test_tidy(self):
        for a, b in {"University Of Washington": "University of Washington", "NE 45th St  & 9th Ave NE ": "NE 45th St & 9th Ave NE", "26th Ave Sw/Sw 100th St": "26th Ave SW/SW 100th St", "Sea Tac": "SeaTac", "NORTHGATE STATION": "Northgate Station", "SODO": "SODO"}.items(): self.assertEqual(tidy(a), b)


class Called(unittest.TestCase):
    def test_boats_and_the_monorail_go_by_name(self):
        self.assertEqual(called("973", "Water Taxi: West Seattle - Downtown Seattle", "watertaxi")[0], "Water taxi"); self.assertEqual(called("M", "Seattle Center - Westlake", "monorail")[0], "Monorail")
        self.assertEqual(called("Fast ferry", "Kitsap Transit fast ferry: Annapolis Foot Ferry", "ferry"), ("Foot ferry", "Kitsap Transit foot ferry: Bremerton – Annapolis"))
    def test_the_rest_keep_theirs(self):
        for x in (("Fast ferry", "Kitsap Transit fast ferry: Seattle – Kingston", "ferry"), ("Ferry", "Washington State Ferries: Edmonds – Kingston", "wsf"), ("973", "Somewhere", "local"), ("FH", "Streetcar: Pioneer Square - Capitol Hill", "streetcar")): self.assertEqual(called(*x), x[:2])


if __name__ == "__main__": unittest.main()
