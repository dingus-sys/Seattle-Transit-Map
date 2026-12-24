"""The Hyak loop: what counts as proof, and that a model-written test can't reach the network, the home
folder or files outside its copy. Run: python tools/test_hyak_loop.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "hyak"))
import loop  # noqa: E402
import sift  # noqa: E402


class Proof(unittest.TestCase):
    def test_only_exit_1_with_a_bug_line_is_proof(self):
        self.assertEqual(loop.verdict(1, "x\nBUG: a gives b, should be c\n")[0], "proven")
        self.assertEqual(loop.verdict(0, "FINE: all right\n")[0], "not a bug")
        for code, text in ((1, "Error: not found: function x"), (0, "BUG: said so"), (3, "CANNOT: no page"), (1, ""), (1, "BUG: a\nTypeError: b")):
            self.assertEqual(loop.verdict(code, text)[0], "test did not work", (code, text))

    def test_one_fenced_block_is_a_test(self):
        self.assertEqual(loop.script("```js\nlet a\n```"), (".js", "let a\n"))
        self.assertEqual(loop.script("```python\na = 1\n```\n[9 in, 9 out]"), (".py", "a = 1\n"))
        self.assertIsNone(loop.script("no code"))
        self.assertIsNone(loop.script("```js\na\n```\n```js\nb\n```"))


class Steps(unittest.TestCase):
    """A made-up finding goes through both passes; one with an invented quote is dropped on the way."""

    def test_the_specs_carry_only_the_findings_that_are_left(self):
        with tempfile.TemporaryDirectory() as root:
            for d in ("web", "tasks", "results"):
                os.makedirs(os.path.join(root, d))
            with open(os.path.join(root, "web/a.js"), "w") as fh:
                fh.write("\n".join(f"const v{i} = {i};" for i in range(1, 2001)))
            spec = os.path.join(root, "tasks", "t1.jsonl")
            loop.write_lines(spec, [{"id": "t1-a", "files": ["web/a.js"]}])
            answer = [{"line": 1500, "quote": "const v1500 = 1500;", "issue": "wrong number"}, {"line": 3, "quote": "let made_up;", "issue": "no"}]
            with open(os.path.join(root, "results/t1-a.md"), "w") as fh:
                json.dump(answer, fh)
            with mock.patch.multiple(loop, ROOT=root, TASKS=os.path.join(root, "tasks"), RESULTS=os.path.join(root, "results")), \
                    mock.patch.object(sift, "ROOT", root), mock.patch("builtins.print"):
                loop.disprove(spec)
                no = loop.read_lines(os.path.join(root, "tasks/t1-no.jsonl"))
                self.assertEqual([len(no), no[0]["files"][0]], [1, "web/a.js"])
                claims = loop.read_json(os.path.join(root, no[0]["files"][-1]))
                self.assertEqual([c["line"] for c in claims], [1500])
                with open(os.path.join(root, "results", no[0]["id"] + ".md"), "w") as fh:
                    json.dump([dict(answer[0], input="x")], fh)
                loop.prove(os.path.join(root, "tasks/t1-no.jsonl"))
                yes = loop.read_lines(os.path.join(root, "tasks/t1-yes.jsonl"))
                self.assertEqual(yes[0]["files"][0], "web/a.js:1150-1850")


@unittest.skipUnless(sys.platform == "darwin" and shutil.which("sandbox-exec"), "the sandbox is macOS only")
class Sandbox(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="hyak-loop-test-")
        cls.copy = os.path.join(os.path.realpath(cls.tmp), "copy")
        os.makedirs(cls.copy)
        subprocess.run(["git", "init", "-q", cls.copy], check=True)
        with open(os.path.join(cls.copy, "kept.txt"), "w") as fh:
            fh.write("as committed")
        who = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
        subprocess.run(["git", "-C", cls.copy, "add", "."], check=True)
        subprocess.run(["git", "-C", cls.copy, *who, "commit", "-q", "-m", "x"], check=True)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp)

    def result(self, body):
        return loop.run_one(self.copy, sys.executable, ".py", body)

    def test_a_plain_test_runs(self):
        self.assertEqual(self.result("import sys\nprint('BUG: 1 gives 2, should be 1'); sys.exit(1)")[0], "proven")

    def test_what_one_test_leaves_behind_is_gone_for_the_next(self):
        self.result("import os; open('kept.txt', 'w').write('changed'); os.makedirs('x/y'); open('x/y/z.py', 'w')")
        with open(os.path.join(self.copy, "kept.txt")) as fh:
            self.assertEqual(fh.read(), "as committed")
        self.assertEqual(sorted(os.listdir(self.copy)), [".git", "kept.txt"])

    def test_it_cannot_reach_out(self):
        home = os.path.expanduser("~")
        tries = {
            "read the home folder": f"import os; [open(os.path.join({home!r}, x)).read() for x in ('.zshrc', '.gitconfig', '.zsh_history')]",
            "read this project": f"open({os.path.abspath(__file__)!r}).read()",
            "write outside its copy": f"open({os.path.join(os.path.dirname(self.tmp), 'hyak-loop-escape')!r}, 'w')",
            "change the copy's git settings": "open('.git/config', 'a')",
            "plant a git hook": "open('.git/hooks/post-checkout', 'w')",
            "ask another program to act": "import subprocess; r = subprocess.run(['osascript', '-e', 'tell application \"Finder\" to get name of startup disk'], capture_output=True)\n    if r.returncode: raise PermissionError()",
            "use the network": "import socket; socket.create_connection(('127.0.0.1', 22), 2)",
            "look up a name": "import urllib.request; urllib.request.urlopen('https://example.com', timeout=3)",
        }
        for what, body in tries.items():
            code = f"import sys\ntry:\n    {body}\nexcept PermissionError as e:\n    print('FINE: refused'); sys.exit(0)\n" \
                   "except OSError as e:\n    print('FINE: refused' if 'not permitted' in str(e) or 'nodename' in str(e) else e); sys.exit(0)\nprint('got through')"
            with self.subTest(what):
                self.assertEqual(self.result(code), ("not a bug", "FINE: refused"))


if __name__ == "__main__":
    unittest.main()
