"""Hidden tests for task C. Usage: python3 grade_c.py ANSWER.txt  (the model's reply)."""
import math, re, sys, types

R = 6371008.8


def hav(a, b):
    la1, la2 = math.radians(a[1]), math.radians(b[1])
    dla, dlo = la2 - la1, math.radians(b[0] - a[0])
    h = math.sin(dla / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlo / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def length(cs):
    return sum(hav(cs[i], cs[i + 1]) for i in range(len(cs) - 1))


def close(p, q, tol=1e-6):
    return abs(p[0] - q[0]) < tol and abs(p[1] - q[1]) < tol


src = open(sys.argv[1]).read()
m = re.search(r"```(?:python|py)?\n(.*?)```", src, re.S)
code = m.group(1) if m else src
mod = types.ModuleType("ans")
try:
    exec(code, mod.__dict__)
    f = mod.split_polyline
except Exception as e:
    print(f"0/9 does not load: {e}")
    sys.exit()

L = [[-122.30, 47.60], [-122.30, 47.61], [-122.29, 47.61], [-122.29, 47.62]]
tot = length(L)
tests = []


def t(name, fn):
    try:
        ok = bool(fn())
    except Exception as e:
        ok = False
        name += f" ({type(e).__name__}: {e})"
    tests.append((ok, name))


t("whole line", lambda: len(f(L, 0, 1)) == 4 and close(f(L, 0, 1)[0], L[0]) and close(f(L, 0, 1)[-1], L[-1]))
t("half length", lambda: abs(length(f(L, 0, 0.5)) - tot / 2) < 0.5)
t("middle keeps inner vertices", lambda: [list(map(float, p)) for p in f(L, 0.1, 0.9)[1:-1]] == [L[1], L[2]])
t("piece length", lambda: abs(length(f(L, 0.2, 0.7)) - 0.5 * tot) < 0.5)
t("reversed", lambda: (lambda a, b: len(a) == len(b) and all(close(p, q) for p, q in zip(a, b[::-1])))(f(L, 0.7, 0.2), f(L, 0.2, 0.7)))
t("f0 == f1", lambda: (lambda r: len(r) == 2 and close(r[0], r[1]))(f(L, 0.4, 0.4)))
D = [[-122.3, 47.6], [-122.3, 47.6], [-122.3, 47.61], [-122.3, 47.61], [-122.29, 47.61]]
t("zero-length segments", lambda: all(not math.isnan(c) for p in f(D, 0.05, 0.95) for c in p) and abs(length(f(D, 0.05, 0.95)) - 0.9 * length(D)) < 0.5)
t("zero-length line", lambda: (lambda r: len(r) == 2 and close(r[0], [1.0, 2.0]) and close(r[1], [1.0, 2.0]))(f([[1.0, 2.0], [1.0, 2.0]], 0.2, 0.8)))
t("endpoint on a vertex not doubled", lambda: (lambda r: all(not close(r[i], r[i + 1], 1e-12) for i in range(len(r) - 1)))(f(L, 0, 1)))

print(f"{sum(ok for ok, _ in tests)}/{len(tests)} passed")
for ok, name in tests:
    if not ok:
        print("  FAIL", name)
