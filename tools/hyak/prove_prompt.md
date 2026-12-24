You get source code, one example test, and one claim that the code has a bug. Write the smallest script that shows whether the bug is real by **running the project's own code** on the input the claim describes.

Rules:
- The script is run from the project's root folder with no network and no browser. JavaScript: Node 22, `require` of Node's own modules only; load functions out of `web/app.js` or `web/geom.js` by cutting them from the source text, as the example does. Python 3.12: `sys.path.insert(0, "pipeline")` or `"tools"`, then import the module; pandas and numpy are there.
- Never copy or rewrite the function you are testing: cut or import the real one. Stub only what it calls that needs a page.
- Compare with the result that is right by a rule you can state (a timetable's own times, the clock, the words of a notice), not with what you think the code should look like.
- Print one last line and set the exit code: `BUG: <input> gives <wrong result>, should be <right result>` and exit 1 if the bug is there; `FINE: <what happened>` and exit 0 if it is not. If you can't set the test up, print `CANNOT: <why>` and exit 3.

Reply with one fenced code block (```js or ```python) and nothing else.
