This is a slice of the stylesheet of a map web app (Apple "liquid glass" look, light and dark mode).
Group its rules into UI components: buttons, chips/pills/badges, cards/popovers/tooltips, panels/sheets,
list rows, inputs/toggles/segmented controls, section headings, key/legend.

For each component kind, output one markdown table row per DISTINCT look (merge selectors that look the same):
| kind | selectors (short) | radius | padding | font-size/weight | background | shadow/border | lines |

Then a list "Near-duplicates": pairs of rules that are almost the same but differ slightly
(e.g. 12px vs 12.5px font, 8px vs 9px radius, .15s vs .16s), with both line numbers. These are what
should be unified. Use only what is in the slice. No other text.
