Below are the routes of a Puget Sound transit map, one per line: `id | agency | short name | badge label | long name | service type`.

Riders see the short name / badge on the map and the long name on cards. Find **inconsistencies and mistakes a rider would notice**:
- Long names written different ways for the same kind of thing ("Downtown Seattle - X" vs "X / Downtown", " - " vs " – " vs " to ", "via"), abbreviations, ALL CAPS, codes left in.
- A badge label that doesn't match the short name, is empty, or is too long for a small badge (over 4 characters).
- A route whose service type looks wrong for its name (e.g. an "Express" marked as all-day local, a ferry not marked ferry).
- Duplicated or near-duplicated routes.
- Typos.

Rules: report concrete rows (quote the id). Reply as a JSON array of `{ "id": <str>, "issue": <str>, "suggest": <str> }`, or `[]`.
