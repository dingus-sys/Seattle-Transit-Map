# The panel redesign (December 27, 2026)

What changed, why, and what was measured. How the code is laid out is in `CLAUDE.md` ("Panel pages").

## What was wrong

- On a phone, the resting page showed eight buttons and none led to Layers, Alerts, the legend or About.
- Service types were explained in four places with different words: the home key, Layers, the Guide and an "i" card.
- A stop page was 12.5 screens long on a phone, because every departure had its own row.
- Settings, the legend and layers were three places for one question: what am I looking at?

## What other maps do

Used in a browser: Google Maps, Apple Maps, Citymapper, ÖBB Scotty, TriMet, Sound Transit, OpenStreetMap,
TRAVIC and OpenRailwayMap. From store pictures only: Transit, OneBusAway, Citymapper, SBB Mobile, TfL Go,
ÖBB Scotty. (trafimage was seen only behind its cookie notice; TfL, MTA and Moovit refused the browser.)

| Idea | Seen in | Here |
| --- | --- | --- |
| Search first, with very little beside it | Google Maps, Apple Maps, Transit | Home |
| One row for a line and direction, then its next few times | Transit, TriMet | Stop pages, Near me |
| Layers opened from the map | Google Maps, OpenStreetMap, OpenRailwayMap, TRAVIC | Layers button |
| Legend and layers kept apart, the legend easy to miss | OpenStreetMap, OpenRailwayMap | Avoided: the key is the switch |
| Light or dark in the map's own settings | TriMet | Display tab |

## Three designs compared

| | A: rail of icons | B: map first | C: bottom tabs | Before |
| --- | --- | --- | --- | --- |
| Map left clear, 1440 x 900 | 70% | 96% (88% with the key open) | 74% | 72% |
| Map left clear, 390 x 844 | 86% | 85% | 86% | 80% |
| First click right, desktop (of 12) | 11 | 11 | 9 | 11 |
| First click right, phone (of 12) | 11 | 11 | 7 | 6 |

The first-click test gave a model that had not seen the site one picture and one task ("find when the
next bus leaves", "hide the ferries") and scored the first place it pressed. It is a cheap stand-in for
people: good for finding what can't be found, not for taste.

B was chosen, with two things from the others: the key stays open on a wide window (A), and the actions
carry words, not only icons (C).

## Decisions

- **One panel, one page at a time.** Back always goes to what was there before.
- **The key is the quick layer switch.** It replaces the filter pills, the settings list and the Guide's
  service types. The full list, symbols and display settings are one page with three tabs.
- **Departures are grouped** by line and direction, with up to three times each.
- **Longer explanations moved, not removed.** Bike lane kinds, alert marks, vehicle marks and how full a
  bus is are in the Symbols tab or under the thing they explain.
- **Kept as they were:** the map drawing, route colors, hover cards, the planner's searches, the timetable
  page, ferry conditions, the date picker's choices, and the colors and type of the original.
