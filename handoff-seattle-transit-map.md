# active-memory handoff: King County Transit Map, hover card and place pin fixes

**Handoff #1** · 2026-12-25 · Lineage: #1 (2026-12-25): fixed the hover card swoop (PR 27) and the destination pin lag (PR 30), both live

## 0. Instructions for Claude (read first)

You are continuing work from a previous chat. That chat is gone; this file is the complete context and the source of truth.

1. Read this whole file before replying.
2. Follow sections 3 (Style), 4 (Hard rules) and 5 (Corrections) in every reply, for the rest of this chat. They override your defaults.
3. Use the values in section 8 exactly. Never round, re-estimate, or "correct" them.
4. Do not suggest anything listed in section 7 (Changed / rejected) again unless the user brings it up.
5. Code word: None active. If the user types /amcodeword, start every reply with the phrase they choose (default "Yes Boss!").
6. Your first reply: at most 5 lines covering the goal, the current state, and the next step (section 11). Mention any files from section 13 that were not attached. Ask the questions in section 12 if there are any. End with "Ready to continue with <next step>?" Then wait for the user's go.

## 1. Mission
- **Goal:** Fix a hover card animation bug in the King County Transit Map, then the destination pin lag.
- **Done looks like:** Both fixes live and verified on the public site. **Reached.**
- **Why it matters / context:** A hover card swooped in from the upper left, could pass over a still pointer and dismiss itself.

## 2. About the user (as relevant to this work)
- Owns the repo `dingus-sys/Seattle-Transit-Map` (commits as Nicholas Kaparulin) and runs other Claude sessions on it at the same time, so `main` moves often.
- Writes short, casual messages.

## 3. Style & communication
- **Language:** English.
- **Tone:** Direct, plain, honest about what is not done or not verified.
- **Reply length:** Short.
- **Formatting:** Markdown; full-URL links for pull requests; no bare `#123`.
- **Working style:** Act without needless questions; show before and after screenshots; ask before merging.
- **Avoid:** Claiming success without fresh evidence; one-off fixes.

## 4. Hard rules (word for word)
Read `CLAUDE.md` in the repo first; it is newer than this file if they differ.
1. "**Never commit an API key.**"
2. "Before every commit: `git grep --cached -F "<the key>"` finds nothing. Don't paste keys into chat or print them."
3. "**Don't hand-edit `site/data/*.json`.**"
4. "**Don't use official agency logos**"
5. "never force-push" (use a new `claude/<topic>-...` branch instead)
6. "They notice when a fix is a one-off. Fix the class of problem (find all the places it happens), and check several other places afterwards."
7. "Always show before and after screenshots of what changed; send them the relevant ones."
8. "Ship each requested website update to `main`, wait for checks and GitHub Pages, then verify the live site. Respect an explicit request for review-only or local-only work. Update the separate Claude artifact only when requested."

## 5. Corrections log
None. (The user corrected nothing in this chat.)

## 6. Decisions
| Decision | Why |
|---|---|
| Hover card `#tip` is placed with `translate`, not `transform` | CSS `scale` was scaling the `transform` offset |
| Pin's hover lift and transition act on its inner `svg` | MapLibre positions the marker element with `transform` |
| PR 27 and PR 30 squash-merged | The user said "Merge PR 27", then "yes" to "Merge PR 30 once its checks pass?" |
| Work finished on Dec 23 is not reopened | Both PRs are merged |

## 7. Changed / rejected
- "PR 27 included the flaky hover trace test fix" → wrong: it let the test pass without tracing the line; PR 29 replaced it and was merged 2026-12-23 (commit 237e4bf).
- "Compass arrow points the wrong way" (open item) → fixed on `main` by another session, PR 32 (commit 64bc71b). The suggested task card for it is no longer needed. Not re-tested here.
- "PR 29 is still open" → merged.

## 8. Data & facts (exact)
| Fact | Value |
|---|---|
| PR 27 merge commit | 16145ec |
| PR 30 merge commit | 1d5c612 |
| First live build with the pin fix | b2f4345, publish run 51408821878, pin test 8/8 on the public site (3/8 before) |
| Hover card check on the public site after PR 27 | 13/13 (5/13 before) |
| `main` and live site on 2026-12-25 | 7255412 (run 51691634860, built 2026-12-25T00:23:47Z) |
| Public site | https://dingus-sys.github.io/Seattle-Transit-Map/ |
| Publish run duration seen | about 50 to 65 minutes (full checks, then deploy) |

- A publish run skips its deploy on purpose if a newer commit that changes the site reached `main`; that commit's run publishes.
- The live-check workflow commits screenshots to `claude/**` branches under `live-check/`; remove them before merging.
- `tools/test_pin.js` cannot run against the public site unmodified: `routeMapLibre` blocks all https. Allow `dingus-sys.github.io`, `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`.
- The cloud container needs `pip install -r requirements.txt` before the Python checks.

## 9. People, terms & names
- **People:** the user (repo owner).
- **Terms & nicknames:** pin = searched-place marker `.place-pin-marker`; location dot = `.user-marker`; publish run = "Publish map to GitHub Pages" (`pages.yml`); checks = "Check map" (`checks.yml`).
- **Names in use:** `tools/test_pin.js`, `tools/test_hover_cards.js`, `tools/test_hover_trace.js`, `web/app.css`, `web/app.js` (`tipPlace`, `tipAim`, `pointCone`).

## 10. Work state
| Item | Status | Version / location | Notes |
|---|---|---|---|
| Hover card swoop | done, live | PR 27 | None |
| Destination pin lag, hover lift, tip 6 px high | done, live | PR 30 | Rules still on `main` as of 7255412 |
| Faint hard-edged shadow around the pin | not fixed, not requested | `web/app.js`, SVG filter `pin-shd` | Likely cause: `feDropShadow` clipped at the svg edges, on top of the CSS `drop-shadow`. Offered as a small fix; no answer |
| PR 39 "Hover card test: pick a stop whose card the pointer can reach" | open draft, another session's | branch `claude/kind-wright-uiych1` | Not examined |
| PR 13 "Make downtown easier to read" | open draft, older | GitHub | Not examined |

**The pin shadow, as explained to the user (2026-12-25):**
- What it looks like: a faint box-shaped shadow with straight edges along the bottom and right side of the pin, seen in an enlarged screenshot from 2026-12-23. A pin's shadow should follow its round shape.
- Why remove it: purely cosmetic, so there is no need to unless it bothers the user. It may matter a bit more now, because the box grows with the pin on hover.
- Likely cause (not tested): two shadows. The one inside the pin's SVG (`pin-shd`) is cut off at the image's edges, and the style sheet adds another. Dropping the inner one should leave a clean shadow.

## 11. Next steps
1. **Next action:** Ask the user whether they want the faint pin shadow removed; do nothing until they say.
2. If yes: branch from the latest `main`, write a failing check, fix, open a draft PR, show before and after, merge only when asked.

## 12. Open questions ⚠️
- Remove the hard-edged shadow around the pin? (yes / leave it) Asked; the user asked why, got the explanation in section 10, and has not decided.

## 13. Re-attach checklist
Nothing to attach.

---
<sub>Audit: 13/13 sections · 8 rules · 0 corrections · 7 data points · secrets removed: none found · generated by active-memory</sub>
