// Puts new HTML in place of old by changing only what differs. A minute that ticks over changes one piece of text: nothing
// flickers, a list stays scrolled where it was, the keyboard stays on its button, a moving drawing keeps moving.
const shelf = document.createElement('template'), KEEP = new Set(['open']);
export function patch(node, html) {
  if (node.said === html) return false; node.said = html; shelf.innerHTML = html; const focus = node.contains(document.activeElement) && document.activeElement.dataset?.k; children(node, shelf.content);
  if (focus && document.activeElement?.dataset?.k !== focus) node.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true }); return true;
}
const key = (n) => (n.nodeType === 1 ? n.getAttribute('data-k') : null), same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b);
function children(a, b) {
  const keyed = new Map(); for (const c of a.children) { const k = key(c); if (k) keyed.set(k, c); } let at = a.firstChild;
  for (const n of [...b.childNodes]) { const k = key(n), m = k ? keyed.get(k) : at && same(at, n) ? at : null; if (m && same(m, n)) { if (m === at) at = at.nextSibling; else a.insertBefore(m, at); one(m, n); } else a.insertBefore(n, at); }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}
function one(a, b) {
  if (a.nodeType !== 1) { if (a.data !== b.data) a.data = b.data; return; }
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value); for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && !KEEP.has(name)) a.removeAttribute(name); children(a, b);
}
