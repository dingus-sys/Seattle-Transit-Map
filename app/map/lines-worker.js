// Works out where the lines lie, away from the page's own thread. Asks nothing of the page and draws nothing.
import { bold, build, layout } from './geometry.js';
let model, spare = [];
onmessage = ({ data: q }) => {
  if (q.load) {
    const [network, bikes] = q.load.map((b) => JSON.parse(new TextDecoder().decode(b))); model = build(network, bikes);
    const n = model.x.length, still = new Float32Array(n * 3); for (let i = 0; i < n; i++) { still[i * 3] = model.x[i]; still[i * 3 + 1] = model.y[i]; still[i * 3 + 2] = model.s[i]; }
    const segs = new Int32Array(model.segs.length * 4), piece = new Map((bikes?.pieces || []).map((p, i) => [p, i])); model.segs.forEach((g, i) => { segs.set([g.piece ? -1 : g.street, g.piece ? piece.get(g.piece) : g.band, g.way || 1, g.piece ? 0 : network.streets[g.street].row[g.band][1] * g.way], i * 4); });
    postMessage({ still, seg: model.seg.slice(), segs, strokes: model.strokes.map(({ kind, first, count, into }) => ({ kind, first, count, into })) }, [still.buffer, segs.buffer]);
  } else if (q.back) spare.push(q.back);
  else { bold(q.bold || 1); const old = spare.pop(), out = layout(model, q.zoom, new Set(q.hidden), old ? new Float32Array(old) : undefined); postMessage({ layout: out, zoom: q.zoom, ask: q.ask }, [out.buffer]); }
};
