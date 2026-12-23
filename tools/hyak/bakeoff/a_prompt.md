Below is JavaScript from a transit map's trip planner. SCHED is a timetable object; PT_FMT is an
Intl.DateTimeFormat for America/Los_Angeles with weekday "short" and hour12 false. pacificAt(date)
must return the timetable day key for that date ("day") and for the previous calendar day ("prev",
used for trips after midnight that started the evening before).

Find every real bug. For each: line (quote it), what goes wrong for a rider, and the fix.
Do not list style issues or things that are correct. Max 120 words.
