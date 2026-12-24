Below is a list of bus/train stop names shown to riders on a Puget Sound transit map, one per line, from one agency's timetable feed (`agency | name`).

Find **inconsistencies a rider would notice**, and describe each as a general rule that could be applied in code, with examples. Look for:
- The same thing written different ways: "and" vs "&" vs "/", "St" vs "St." vs "Street", "Av" vs "Ave", "NE 8th St" vs "Northeast 8th", "Stn" vs "Station", "TC" vs "Transit Center", "P&R" vs "Park & Ride".
- Internal codes or noise left in names: bay/stop numbers, "(Inbound)"/"NB"/"Bay 3" where most names don't have them, trailing punctuation, double spaces, stray quotes.
- Capitalization problems: ALL CAPS names, "Mlk" vs "MLK", "Nw" vs "NW", lower-case words.
- Obvious typos in street or place names.

Rules:
- Report patterns, not every instance: give up to 5 example names for each.
- Say how many names in this list follow each variant, roughly.
- Don't report things that are normal for addresses (e.g. "NE 45th St & 15th Ave NE" is fine).
- Reply as a JSON array of `{ "pattern": <str>, "examples": [<str>...], "count": <int>, "rule": <str>, "risk": <str: what the rule could get wrong> }`, or `[]` if the names are consistent.
