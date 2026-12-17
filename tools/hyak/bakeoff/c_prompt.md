Write a Python 3 function (standard library only):

def split_polyline(coords, f0, f1):
    """coords: list of [lon, lat] (at least 2 points). Return the part of the line between
    fractions f0 and f1 (each 0..1) of its total length, as a list of [lon, lat].
    - Length is measured in metres with the haversine formula, earth radius 6371008.8 m.
    - The start and end points are interpolated inside their segments (linear in lon/lat is fine).
    - Every original vertex strictly between them is kept, in order.
    - If f0 > f1, return the same piece reversed (it starts at f0's point).
    - If f0 == f1, return [p, p] where p is that point.
    - Zero-length segments (repeated points) must not crash or produce NaN.
    - If the whole line has zero length, return [coords[0], coords[0]].
    """
Return only the code.
