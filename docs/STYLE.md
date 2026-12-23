# Style standard

One value per thing, so every card, chip, button and route looks and moves alike. The values live
as CSS variables in `:root` at the top of `web/app.css`; `tools/test_style_consistency.py` (run by
the Checks workflow) fails on new literal values where a variable belongs. Change a value here and
in `:root` together.

## Colour

Use the theme variables; they switch with light and dark mode, so a component needs no dark rule.

| Variable | Light | Dark | For |
|---|---|---|---|
| `--ink`, `--ink-2`, `--muted` | #1d1d1f, #3a3a3c, #636368 | #f5f5f7, #e5e5ea, #a1a1a6 | text, strongest to weakest |
| `--accent` | #0062cc | #4aa3ff | links, focus, the chosen control |
| `--accent-fill` | #0062cc | #0a6fdc | a filled button under white text |
| `--live-fg` / `--live-bg` | #12733a | #4ade80 | real-time times and the live marker |
| `--warn-fg` / `--warn-bg` | #a04607 | #fbbf24 | delays, moved stops, stale data |
| `--cancel-fg` / `--cancel-bg` | #b91c1c | #ff6b7f | cancelled trips, closures |
| `--fill`, `--fill-2` | grey at 12% / 20% | 24% / 34% | control and chip backgrounds |
| `--panel-bg`, `--panel-sub`, `--panel-border`, `--hair` | | | the side panel and its rows |
| `--glass`, `--glass-solid`, `--rim`, `--shadow` | | | the "liquid glass" floating controls |

**Status has three colours, everywhere.** Good / on time / live / every day: `--live-fg`.
Late by a little, busy, detour, part-time, steep, stale: `--warn-fg`. Late, closed, suspended,
cancelled, delete: `--cancel-fg`. Tints are `color-mix(in srgb, var(--x) 10-18%, transparent)`.
Vehicle status, occupancy, alerts, suspended stops and timetable pills all use them (Dec 17: they
had five greens, five ambers and four reds, and dark-mode timetable alerts were dark red on dark).
Information (a notice, not a problem) is `--accent`. The one exception is `.stat-dot`: an 8px dot needs the bright #ff9500 / #ff3b30 to be seen.

Route and service colours are data, not style: `CAT` and `LINE` in `web/geom.js` (Link, Swift,
streetcar, ferries in their agencies' own colours) and `BIKE_KINDS` in `web/app.js`.

**Dark mode.** `data-theme` on `<html>` is the reader's choice (`dark`, `light`, or absent for Auto);
`data-dark="1"` is what is showing. Only the `:root` colour blocks read `data-theme` and
`prefers-color-scheme` (they must work before `app.js` runs). A component that needs a dark value
uses a theme variable, or else `:root[data-dark="1"] .thing`. Never `[data-theme="dark"] .thing`:
it stays light under Auto on a dark system (Dec 17: the live ETA, live waves and "stay on" pill did).

## Shape

| Variable | Value | For |
|---|---|---|
| `--r-xs` | 6px | badges, small buttons |
| `--r-sm` | 8px | controls, inputs, list rows |
| `--r-md` | 10px | fields, calendar cells, focus rings |
| `--r-group` | 12px | grouped lists and cards in the panel |
| `--r-lg` | 14px | popovers and overlay cards |
| `--r-xl` | 16px | hover cards, the wide panel |
| `--r-sheet` | 18px | the panel sheet |
| `--r-pill` | 999px | chips and pills |

`50%` for circles. Allowed literals: hairline decorations of 4px or less, the map popup's 22px glass
and the 38px icon tile's 11px.

## Motion

| Variable | Value | For |
|---|---|---|
| `--t-press` | .12s | the press-down of a button; the location cone following the compass |
| `--t-fast` | .15s | hover, colour and opacity changes |
| `--t-base` | .2s | small moves: chevrons, inputs |
| `--t-slow` | .25s | larger moves, card morphs |
| `--spring`, `--spring-soft`, `--ease-out` | | the press release and sheet moves |

Longer values (.3s and up) are specific animations (pulses, the live waves) and stay literal.
On the map, MapLibre paint transitions are set in `app.js` (`*-transition`), and only on constant
values (see `CLAUDE.md`: never animate a data-driven expression).

## Type

`--font` (text) and `--font-display` (titles). Times and counts use `--font` with
`font-variant-numeric: tabular-nums` (the `.num` class), so digits line up without a second face.

Text sizes are Apple's type scale, as variables (no literal px for text):

| Variable | Size | Use |
|---|---|---|
| `--fs-caption2` | 11px | tags, badges, small labels |
| `--fs-caption` | 12px | secondary lines, chips, meta |
| `--fs-footnote` | 13px | list rows, card text |
| `--fs-subhead` | 15px | row titles, inputs, buttons |
| `--fs-body` | 17px | panel bar titles, the back button |
| `--fs-title3` | 20px | trip times, small titles |
| `--fs-title2` | 22px | hero titles |
| `--fs-title` | 24px | the panel's page title |

Glyph sizes for icons (arrows, close crosses, symbols drawn in text) stay literal: they size a
picture, not words. Hierarchy comes from weight and colour first, size second.

## Words

Headings, labels and buttons are sentence case: "Service alerts", "Rail station", "Plan a trip
here". Proper names keep their capitals (Park & Ride, Night Owl, Seattle Streetcar, Water Taxi).
A page has one name, the one in its top bar, wherever it is linked from ("Stay on board", not also
"Stay on the Bus"). Counts agree in number (`nWord`: "1 stop", "2 stops"). Times read as they are
spoken: "in 5 min", "Due now", "7:18 PM". `tools/test_style_consistency.py` (`Wording`) fails on a
Title Case heading or legend label.

## Words

The same thing has the same name everywhere. Current usage, kept:

- Durations: "12 min" (never "mins" or "minutes" in a time label); "min trip" on trip cards.
- Departures: "Leave in 4 min · 9:23 PM"; "there in 25 min"; "in 4 min" for a live arrival.
- Clock: "9:23 PM", Seattle time, no leading zero.
- Route names: the agency's short name on tags (`tagLabel`: Swift OR/BL/GN on tags, "Swift Blue" on cards).
