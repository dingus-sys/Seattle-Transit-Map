Review the USER-VISIBLE TEXT in this slice of a transit map web app (JavaScript that builds HTML in
template strings). Only text a rider reads counts: element text, button labels, aria-label, title,
toast messages, placeholder. Ignore code, comments, CSS classes, ids, console messages.

The house style (docs/STYLE.md):
- Sentence case for headings, labels and buttons: "Service alerts", "Rail station", "Plan a trip
  here". Proper names keep capitals: Link, Sounder, RapidRide, Swift, Night Owl, Park & Ride,
  Seattle Streetcar, Water Taxi, Washington State Ferries, King County Metro, Sound Transit.
- One word per thing: "route" for a bus route (a train is a "line": 1 Line, 2 Line), "stop" for a
  bus stop, "station" for rail, "Stay on board" for through-routes, "Get off at" (never "alight").
- Counts agree with their number: "1 stop", "2 stops" (template code like `${n} stops` with no
  singular case is a finding when n can be 1).
- Times: "in 5 min", "Due now", "7:18 PM". No "mins", no "Min".
- Plain words, no transit jargon (alight, headway, block, deadhead, revenue service) in rider text.

Report each piece of visible text that breaks one of these. Output a JSON array and nothing else.
Each item: {"line": N, "quote": "the exact text as written on that line", "rule": "which rule",
"suggest": "the text it should be"}. At most 12 items. If everything follows the style, output [].
