Audit this slice of `web/app.js` for real accessibility and keyboard interaction bugs.

Look ONLY for concrete bugs actually present in the code shown:
1. Interactive non-button elements (`<div`, `<span`, `<li` with click/tap handlers) missing `<button>`, `role="button"`, `tabindex="0"`, or `Enter`/`Space` keyboard handling.
2. Dynamic controls (toggles, tabs, chips, accordion/expanders, filter buttons, pickers) missing or failing to update `aria-pressed`, `aria-expanded`, `aria-selected`, `aria-label`, or accessible names (especially icon-only buttons).
3. Broken focus management: modals/dialogs/popups/search results that don't close on `Escape`, trap/lose focus when dismissed, or hide focused descendants.
4. Status updates, errors, or route/stop selections where screen readers receive no live announcement or unhelpful text, or icons not marked `aria-hidden="true"`.

Rules:
- Only cite exact line numbers, code quotes, and behavior visible in this slice. Do not guess what helper functions in other slices do if not visible.
- Ignore style or CSS formatting issues.
- Reply as a JSON array of `{ "line": <int>, "quote": <str>, "issue": <str>, "fix": <str> }`, or `[]` if none.
