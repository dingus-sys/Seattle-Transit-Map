"""Where the water is, small enough for the trip search to ask before it sends anybody on foot: one bit for each 50 m.

Reads the picture that pipeline/build_water.py draws from the base map (site/data/water.json) and writes six whole numbers (map zoom, first
column and row, dots to a tile, width, height) and then the dots, eight to a byte, packed with deflate.
"""
import base64, json, struct, zlib


def dots(png, w, h):
    """The rows of a gray picture whose rows aren't filtered, which is how build_water.py writes them."""
    at, body = 8, b""
    while at < len(png):
        size, tag = struct.unpack(">I4s", png[at:at + 8])
        if tag == b"IDAT": body += png[at + 8:at + 8 + size]
        at += 12 + size
    raw = zlib.decompress(body); rows = [raw[y * (w + 1):(y + 1) * (w + 1)] for y in range(h)]
    if len(raw) != h * (w + 1) or any(r[0] for r in rows): raise ValueError("water.json isn't the picture build_water.py writes")
    return b"".join(r[1:] for r in rows)


def water(path):
    d = json.load(open(path)); w, h = d["w"], d["h"]; gray = dots(base64.b64decode(d["png"]), w, h)
    if w % 8: raise ValueError("the picture's width must be a whole number of bytes")
    bits = bytearray(w * h // 8)
    for i, v in enumerate(gray):
        if v > 127: bits[i >> 3] |= 1 << (i & 7)
    pack = zlib.compressobj(9, zlib.DEFLATED, -15)
    return struct.pack("<6I", d["z"], d["x0"], d["y0"], d["px"], w, h) + pack.compress(bytes(bits)) + pack.flush()
