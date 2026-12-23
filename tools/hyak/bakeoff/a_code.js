  const ymdOf = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, "0")}${String(t.getUTCDate()).padStart(2, "0")}`; };
  // The timetable for a date: its sample day (weekday, Saturday, Sunday), or, on a holiday or
  // after a service change, that date's own trips (the sample day nearest it, with the routes
  // that differ swapped for their real trips that day; see special_days in process_gtfs.py).
  function schedDayKey(ymd, wkey) {
    const v = SCHED && SCHED.special ? SCHED.special[ymd] : undefined;
    if (v === undefined || !SCHED.variants || !SCHED.variants[v]) return wkey;
    const k = "v" + v;
    if (!SCHED.days[k]) {
      const V = SCHED.variants[v], drop = new Set(V.drop);
      const list = (SCHED.days[V.base] || []).filter(([pi]) => drop.has(SCHED.patterns[pi].r)).concat(V.add);
      list.sort((a, b) => a[1] - b[1]);
      SCHED.days[k] = list;
      if (SCHED.byPat) {
        const m = new Map();
        for (const [pi, s0, du] of list) { if (!m.has(pi)) m.set(pi, []); m.get(pi).push([s0, du]); }
        SCHED.byPat[k] = m;
      }
    }
    return k;
  }
  function pacificAt(date) {
    const at = date instanceof Date ? date : new Date();
    const parts = Object.fromEntries(PT_FMT.formatToParts(at).map((p) => [p.type, p.value]));
    const key = (w) => (w === "Sat" ? "saturday" : w === "Sun" ? "sunday" : "weekday");
    const prevW = { Mon: "Sun", Tue: "Mon", Wed: "Tue", Thu: "Wed", Fri: "Thu", Sat: "Fri", Sun: "Sat" }[parts.weekday];
    const y = +parts.year, mo = +parts.month, d = +parts.day, ymd = ymdOf(y, mo, d);
    const day = schedDayKey(ymd, key(parts.weekday)), prev = schedDayKey(ymdOf(y, mo, d - 1), key(parts.weekday));
    return { day, prev, ymd, special: day[0] === "v", secs: (+parts.hour % 24) * 3600 + +parts.minute * 60 + +parts.second + at.getMilliseconds() / 1000, date: at };
  }
  function pacificNow() {
