Audit this HTML page (the shell of a transit map web app: panel, tab bar, map controls, search,
popovers) for ACCESSIBILITY PROBLEMS a screen-reader or keyboard user would meet:
- A button or link with no accessible name (icon only, no aria-label or text).
- A control that is not a <button>/<a>/<input> but is clicked (div/span with onclick or
  data-action) without role and tabindex.
- aria-* that points at an id not on the page, aria-expanded/aria-pressed on something that is not
  a button, role="dialog" without a label, aria-hidden on something focusable.
- Inputs with no <label>, aria-label or aria-labelledby. Duplicate ids.
- A live region that will read too much or never read (aria-live on a container that is rebuilt).
Do not report colour, styling or anything you cannot point to on a numbered line.

Output a JSON array and nothing else. Each item:
{"line": N, "quote": "exact markup from that line", "problem": "what a screen-reader or keyboard user meets", "trigger": "when", "fix": "smallest change", "confidence": "high" | "medium"}
At most 10 items. If you find nothing solid, output [].
