Audit this slice of a transit map's geometry pipeline (Python 3 with shapely, numpy, networkx-style
graphs; it snaps bus shapes to streets, builds a shared-corridor network, tidies junctions and lays
bike lanes beside the bus bands), for REAL BUGS:
- Coordinates: [lon, lat] order swapped; degrees used as metres or the reverse (a distance in
  degrees compared with a threshold in metres); a projection applied twice or not at all.
- Geometry results: a shapely operation that can return an empty geometry, a MultiLineString or a
  GeometryCollection where the code assumes one LineString; a point list sliced one short; a line
  reversed on one side of a comparison and not the other.
- Graphs and lists: an edge, node or list changed while it is being iterated; an index kept after
  the list it points into was rebuilt; a pass meant to repeat until nothing changes that can loop
  forever or stop early.
- Numbers: float equality on coordinates; integer overflow in a small numpy dtype; division by a
  length that can be zero.

Identifiers used but not defined here are defined elsewhere: do not report them.
Do not report style, naming, performance, missing comments, or "could be clearer".
Do not report a missing None or empty check unless you can name the input that produces it.
Only report what you can point to on a numbered line and explain how it breaks.

Output a JSON array and nothing else. Each item:
{"line": N, "quote": "exact code from that line", "problem": "what goes wrong", "trigger": "when it happens", "fix": "smallest change", "confidence": "high" | "medium"}
At most 6 items, most serious first. If you find nothing solid, output [].
