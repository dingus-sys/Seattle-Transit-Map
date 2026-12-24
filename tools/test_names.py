"""Slips in the agencies' names are tidied, and names that are right stay as they are.
Run: python3 -m unittest tools.test_names"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
from process_gtfs import tidy_name, tidy_route_name  # noqa: E402


class Names(unittest.TestCase):
    def test_slips(self):
        for wrong, right in [("Sr 520 & NE 40th St", "SR 520 & NE 40th St"), ("Coupeville ", "Coupeville"),
                             ("4TH AVE W  & 112TH ST SW - SB", "4TH AVE W & 112TH ST SW - SB"),
                             ("Se 4th Ave at Glencoe St", "SE 4th Ave at Glencoe St"),
                             ("Northgte-Ballard-Fremont", "Northgate-Ballard-Fremont"),
                             ("Totem Lake TC-Kirkand TC", "Totem Lake TC-Kirkland TC")]:
            self.assertEqual(tidy_name(wrong), right)

    def test_right_names_stay(self):
        for name in ["Sedro-Woolley", "Senior Center", "Swedish Medical Center", "Martin Luther King Jr Way S",
                     "Kent Sr Center", "Canyon Park P&R", "Seaway TC - Canyon Park P&R", "AT&T Bldg", "Airport/Cordata", "6th Ave / Pacific Ave",
                     "Seaplane Base NEX/ Commisary", "152nd Ave NE & Overlake Park&Ride", "NE 45th St & University Way NE", ""]:
            self.assertEqual(tidy_name(name), name)

    def test_lists_of_places(self):
        for name, right in [("Fairhaven&Downtown", "Fairhaven & Downtown"), ("KingMountain&Cordata/WCC", "King Mountain & Cordata/WCC"),
                            ("Stanwood/ Camano Island", "Stanwood / Camano Island"), ("Naswi Am", "NASWI AM"), ("Naswi Wkend", "NASWI Wkend"),
                            ("Children's Hospital - Fremont -Seattle Center West", "Children's Hospital - Fremont - Seattle Center West"),
                            ("545", "545"), ("C Line", "C Line"), ("71X", "71X"), ("Westwood Villge-Shorewood-Gatewood-Alaska Junction", "Westwood Village - Shorewood - Gatewood - Alaska Junction"),
                            ("Shoreline CC-Aurora Vill TC-Kenmore P&R-UW Bothell", "Shoreline CC - Aurora Vill TC - Kenmore P&R - UW Bothell"),
                            ("No. Bend-Snoqualmie-Fall City", "No. Bend - Snoqualmie - Fall City"),
                            ("Tri-Area Loop A", "Tri-Area Loop A"), ("Sedro-Woolley-Concrete", "Sedro-Woolley-Concrete"),
                            ("Bremerton-Silverdale West", "Bremerton-Silverdale West"),
                            ("Blue Ridge/Crown Hill - Ballard - Downtown Seattle", "Blue Ridge/Crown Hill - Ballard - Downtown Seattle")]:
            self.assertEqual(tidy_route_name(name), right)


if __name__ == "__main__":
    unittest.main()
