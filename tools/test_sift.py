#!/usr/bin/env python3
"""Tests for tools/hyak/sift.py, on small files made in a temporary directory."""
import contextlib, io, json, os, sys, tempfile, unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "hyak"))
import sift

# lines 1..40; "dup();" is on lines 10 and 30
LINES = [f"  const v{n} = work({n});" for n in range(1, 41)]
LINES[9] = LINES[29] = "  dup();"


class Sift(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.src = self.write("a.js", "\n".join(LINES))

    def write(self, name, text):
        path = os.path.join(self.dir, name)
        with open(path, "w") as fh:
            fh.write(text)
        return path

    def run_sift(self, *answers, files=None):
        """Each answer: a list of findings, the answer's raw text, or None for no answer."""
        spec = []
        for i, a in enumerate(answers):
            spec.append(json.dumps({"id": f"r{i}", "files": files or [self.src]}))
            if a is not None:
                self.write(f"r{i}.md", a if isinstance(a, str) else json.dumps(a))
        return sift.sift(self.write("spec.jsonl", "\n".join(spec) + "\n\n"), self.dir)

    def one(self, quote, line, files=None, **more):
        return self.run_sift([dict(quote=quote, line=line, issue="x", **more)], files=files)

    def test_answer_forms(self):
        body = json.dumps([{"line": 1, "quote": "work(1);", "issue": "x"}])
        stats = "\n\n[qwen4:35b-a3b-q4_K_M: 3298 in, 13047 out, 240s]\n"
        for text in (body, body + stats, f"```json\n{body}\n```{stats}",
                     f"```\n{body}\n```", body + stats.rstrip() + "  (PROMPT MAY BE CUT: raise --ctx)"):
            self.assertEqual(self.run_sift(text)[1]["kept"], 1, text)

    def test_unreadable_counts_once_and_missing_is_counted(self):
        kept, c = self.run_sift("sorry, [1, 2", "", '{"line": 1}', "[model: 1 in, 2 out, 3s]", None, [])
        self.assertEqual((c["unreadable"], c["missing answers"], c["requests"], c["findings read"]), (4, 1, 6, 0))
        self.assertEqual(kept, [])

    def test_no_quote_and_odd_findings(self):
        _, c = self.run_sift([{"line": 1}, {"quote": "  "}, {"quote": 5}, "text", 7, None, ["a"],
                              {"quote": "..."}])
        self.assertEqual((c["no quote"], c["kept"]), (8, 0))

    def test_quote_matching(self):
        for quote in ("const v5 = work(5);", "constv5=work(5);", "      const v5 = work(5);",
                      "5: const v5 = work(5);", "  5 | const v5 = work(5);",
                      "work(5);\n  const v6", "5:   const v5 = work(5);\n6:   const v6",
                      "const v5 = wo...", "const v5 = wo…"):
            self.assertEqual(self.one(quote, 5)[1]["kept"], 1, quote)
        for quote in ("work(99);", "const ... work(5);"):
            self.assertEqual(self.one(quote, 5)[1]["quote not in source"], 1, quote)

    def test_only_the_files_given(self):
        other = self.write("b.js", "only_in_b();")
        self.assertEqual(self.one("only_in_b();", 1)[1]["quote not in source"], 1)
        self.assertEqual(self.one("only_in_b();", 1, files=[self.src, other])[0][0]["file"], other)

    def test_line_limit_both_sides(self):
        for line in (5, 10, 15, 25, 35):
            kept, c = self.one("dup();", line)
            self.assertEqual((c["kept"], c["line corrected"], kept[0]["line"]), (1, 0, line))
        for line in (4, 16, 24, 36, "10", None, True):
            self.assertEqual(self.one("dup();", line)[1]["wrong line"], 1, line)

    def test_unique_quote_corrects_line(self):
        for line, want, fixed in ((25, 20, 0), (15, 20, 0), (26, 20, 1), (14, 20, 1), ("?", 20, 1), (None, 20, 1)):
            kept, c = self.one("work(20);", line)
            self.assertEqual(c["line corrected"], fixed, line)
            self.assertEqual(kept[0]["line"], want if fixed else line)

    def test_range_is_preferred_then_whole_file(self):
        kept, c = self.one("dup();", 1, files=[self.src + ":25-40"])
        self.assertEqual((kept[0]["line"], c["line corrected"]), (30, 1))
        kept, _ = self.one("work(20);", 20, files=[self.src + ":25-40"])
        self.assertEqual(kept[0]["line"], 20)

    def test_diff(self):
        diff = self.write("c.diff", "@@ -1,3 +1,3 @@\n keep();\n-old(1);\n+new(1);\n tail();\n")
        for quote in ("old(1);", "new(1);", "keep();\nnew(1);\ntail();", "keep();\nold(1);\ntail();"):
            kept, c = self.one(quote, 999, files=[diff])
            self.assertEqual((c["kept"], c["line corrected"], kept[0]["line"]), (1, 0, 999), quote)
        self.assertEqual(self.one("+new(1);x", 1, files=[diff])[1]["quote not in source"], 1)
        self.assertNotIn("line corrected", [self.one("new(1);", "?", files=[diff])[0][0]["line"]])

    def pair(self, a, b):
        return self.run_sift([a], [b])

    def test_duplicates_by_line_limit_and_quote(self):
        f = lambda line, issue: {"line": line, "quote": "dup();", "issue": issue}
        kept, c = self.pair(f(10, "short"), f(13, "a much longer and unrelated text"))
        self.assertEqual((c["duplicates"], kept[0]["issue"], kept[0]["id"], kept[0]["also"]),
                         (1, "a much longer and unrelated text", "r1", ["r0"]))
        self.assertEqual(self.pair(f(10, "short"), f(14, "other"))[1]["kept"], 2)

    def test_duplicates_by_similarity_limit(self):
        a = {"line": 5, "quote": "work(5);", "issue": "one two three four five"}
        b = lambda issue: {"line": 6, "quote": "work(6);", "problem": issue}
        # ratio = 2 * shared words / all words: 0.6 is not enough, 0.8 is
        self.assertEqual(self.pair(a, b("ONE two three six seven"))[1]["kept"], 2)
        self.assertEqual(self.pair(a, b("ONE two three four seven"))[1]["kept"], 1)

    def test_different_files_are_not_duplicates(self):
        other = self.write("b.js", "only_in_b();\nsame();")
        both = [{"line": 1, "quote": q, "issue": "same words"} for q in ("only_in_b();", "work(1);")]
        self.assertEqual(self.run_sift(both, files=[self.src, other])[1]["kept"], 2)

    def test_output_keys_order_and_main(self):
        answer = [{"line": 20, "quote": "work(20);", "problem": "later", "confidence": "low", "id": 7},
                  {"line": 2, "quote": "work(2);", "issue": "earlier", "hot": "loop"}]
        self.run_sift(answer)
        out = os.path.join(self.dir, "spec-sifted.jsonl")
        with contextlib.redirect_stdout(io.StringIO()) as said:
            sift.main([os.path.join(self.dir, "spec.jsonl"), "--results", self.dir])
        with open(out) as fh:
            rows = [json.loads(l) for l in fh]
        self.assertEqual([r["line"] for r in rows], [2, 20])
        self.assertEqual(list(rows[0])[:6], ["file", "line", "quote", "issue", "id", "also"])
        self.assertEqual((rows[0]["hot"], rows[1]["issue"], rows[1]["problem"], rows[1]["confidence"],
                          rows[1]["id"], rows[1]["model_id"]), ("loop", "later", "later", "low", "r0", 7))
        self.assertRegex(said.getvalue(), r"kept\s+2")


if __name__ == "__main__":
    unittest.main()
