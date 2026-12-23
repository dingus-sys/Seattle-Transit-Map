Audit this slice of `web/app.js` or `web/app.css` for dark-mode contrast bugs, hardcoded colors, redundant inline `style=` attributes, and inconsistent CSS shadows/elevation.

Check for:
1. Hardcoded hex/rgb/rgba colors (e.g. `#fff`, `#000`, `#7c3aed`, `#d0213b`) in `web/app.js` inline `style=` strings or `web/app.css` rules that have poor contrast on dark (`#15171c` / `#1c1c1e`) or light (`#ffffff` / `#f5f5f7`) surfaces, or bypass CSS variables / palette tables (`LINE[theme]`).
2. Repeated inline `style="..."` patterns in `web/app.js` that should move to a reusable CSS class in `web/app.css`.
3. `box-shadow` declarations in `web/app.css` that duplicate or drift slightly from the design tokens (candidate shadows to consolidate onto shared CSS variables), OR `rgba(255,255,255,...)` / dark-mode overrides missing `:root[data-dark="1"]` (remember CSS rules must use `:root[data-dark="1"]`, never `[data-theme=...]` on descendants or unprefixed `[data-dark="1"]`).

Rules:
- Only report concrete lines visible in this slice; verify contrast math where claiming low contrast.
- Leave deliberate route-line/agency swatch colors untouched unless contrast or dark-mode mapping is wrong.
- Reply as a JSON array of `{ "line": <int>, "quote": <str>, "issue": <str>, "suggest": <str> }`, or `[]` if none.
