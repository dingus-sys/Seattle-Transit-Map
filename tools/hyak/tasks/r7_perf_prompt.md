Audit this slice of a browser map app (MapLibre, a Web Worker for layout, WebGL ribbons) for **real performance problems on hot paths**.

Hot paths are: pointer/mouse move and hover handlers, map `move`/`zoom`/`render` events, `requestAnimationFrame` loops, timers that repeat (setInterval, polling), per-vehicle and per-feature loops that run on every live update, and layout code run on every zoom.

Report only things like:
- Work repeated on every event that could be cached (rebuilding arrays/maps/regexes/strings, `JSON.parse`/`JSON.stringify`, `querySelector`/`getComputedStyle` inside loops, re-sorting unchanged data).
- O(n^2) scans (`find`/`indexOf`/`filter` inside a loop over the same or another large list) where a Map/Set lookup would do.
- Layout thrash: reading `offsetWidth`/`getBoundingClientRect` right after writing styles, inside a loop.
- Listeners, intervals or observers added repeatedly without removal; caches that grow forever.
- `setData`/`setPaintProperty`/`setFilter` called when nothing changed.

Rules:
- The slice is part of a larger file; a function you cannot see may already cache or guard. If it depends on code you cannot see, say "UNSURE" in the issue.
- Skip code that clearly runs once (startup, a click handler that opens a panel) unless it is very slow.
- Only concrete issues visible in this slice. No style or naming comments.
- Reply as a JSON array of `{ "line": <int>, "quote": <str>, "issue": <str>, "suggest": <str>, "hot": "<which event/loop makes it hot>" }`, or `[]` if none.
