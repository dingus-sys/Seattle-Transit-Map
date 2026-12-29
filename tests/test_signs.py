"""What a bus says on its front changes on the way (maker/signs.py)."""
import os, sys, tempfile, unittest, zipfile
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from maker.signs import signs_of

HEAD = "trip_id,stop_sequence,stop_id,stop_headsign\n"


class Signs(unittest.TestCase):
    def read(self, trips, times):
        with tempfile.TemporaryDirectory() as d:
            with zipfile.ZipFile(os.path.join(d, "kcm.zip"), "w") as z: z.writestr("trips.txt", "route_id,trip_id,trip_headsign\n" + trips); z.writestr("stop_times.txt", times)
            return dict(signs_of(d, {("kcm", "R2"): 0, ("ct", "9"): 1}, {f"kcm-{c}": i for i, c in enumerate("abcd")}))

    def test_a_sign_that_changes_downtown(self):
        got = self.read("R2,t1,Downtown Seattle\nR9,t2,Elsewhere\n", HEAD + "t1,1,a,\nt1,2,b,\nt1,10,d,Madrona Park\nt1,3,c,Madrona Park\nt2,1,a,\n")
        self.assertEqual(got, {(0, (0, 1, 2, 3)): {"Downtown Seattle": [[0, "Downtown Seattle"], [2, "Madrona Park"]]}})
    def test_a_sign_that_never_changes_is_no_news(self): self.assertEqual(self.read("R2,t1,Ballard\n", HEAD + "t1,1,a,Ballard\nt1,2,b,\n"), {})
    def test_a_fuller_sign_wins_and_a_different_one_does_not(self):
        self.assertEqual(self.read("R2,t1,190 Downtown\n", HEAD + "t1,1,a,190 Downtown via WWU\nt1,2,b,190 Downtown via WWU\n"), {(0, (0, 1)): {"190 Downtown": [[0, "190 Downtown via WWU"]]}})
        self.assertEqual(self.read("R2,t1,Spanaway\n", HEAD + "t1,1,a,Tacoma\nt1,2,b,Tacoma\n"), {})
    def test_an_agency_without_signs(self): self.assertEqual(self.read("R2,t1,Ballard\n", "trip_id,stop_sequence,stop_id\nt1,1,a\n"), {})


if __name__ == "__main__": unittest.main()
