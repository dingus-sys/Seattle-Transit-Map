"""Slips in the agencies' names are tidied, and names that are right stay as they are.
Run: python3 -m unittest tools.test_names"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
from process_gtfs import tidy_name  # noqa: E402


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
                     "Kent Sr Center", "NE 45th St & University Way NE", ""]:
            self.assertEqual(tidy_name(name), name)


if __name__ == "__main__":
    unittest.main()
