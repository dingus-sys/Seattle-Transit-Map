// The agencies' own colors belong to lines and vehicles, and to nothing else on the page. [light, dark]
const C = { ferry: ['#0b6e8f', '#0b6e8f'], wsf: ['#007b5f', '#007b5f'], watertaxi: ['#0b6e8f', '#0b6e8f'], sounder: ['#4b5563', '#5a6a80'], link1: ['#28813f', '#28813f'], link2: ['#007cad', '#007cad'], linkT: ['#f18b21', '#f18b21'], monorail: ['#6d7480', '#6d7480'], streetcar: ['#ec532b', '#ff6a42'],
  rapidride: ['#c8102e', '#dd2540'], swiftOR: ['#d65d39', '#e87450'], swiftBL: ['#2c68f6', '#2c68f6'], swiftGN: ['#4ca830', '#5cbd3f'], frequent: ['#1d4ed8', '#2b60e6'], local: ['#426cb8', '#4a72b4'], peak: ['#4468a6', '#4468a6'], shuttle: ['#426cb8', '#4a72b4'], dart: ['#b83280', '#c2408a'],
  'bike-trail': ['#047857', '#17a57c'], 'bike-pbl': ['#4d7c0f', '#7aa82c'], 'bike-offst': ['#047857', '#17a57c'], 'bike-buffered': ['#a21caf', '#c750d3'], 'bike-lane': ['#db2777', '#ea5a98'], 'bike-climb': ['#db2777', '#ea5a98'], 'bike-greenway': ['#16a34a', '#34b866'], 'bike-sharrow': ['#ca8a04', '#d9a22a'], 'bike-unknown': ['#64748b', '#8593a8'], 'bike-unpaved': ['#9a3412', '#c46a45'] };
export const palette = (theme) => Object.fromEntries(Object.entries(C).map(([k, v]) => [k, v[theme === 'dark' ? 1 : 0]]));
const light = (c) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }, against = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export const contrast = (a, b) => against(light(a), light(b));
/** White or black letters on a color, whichever can be read. White where it is good enough: that is how the agencies' own signs look. */
const OWN = { '#f18b21': '#231f20' };                                                                    // the T Line's sign is black on orange, as Sound Transit's is
const signs = new Map();
/** A number's sign: {fill, ink}. Letters are white; a color too light for them is made a little darker behind the number, never on the line. */
export function signOn(c) {
  if (OWN[c]) return { fill: c, ink: OWN[c] }; let s = signs.get(c); if (s) return s; let fill = c;
  for (let k = 0.97; contrast(fill, '#ffffff') < 4.6 && k > 0.6; k -= 0.03) fill = '#' + [1, 3, 5].map((i) => Math.round(parseInt(c.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
  s = { fill, ink: inkOn(fill) }; signs.set(c, s); return s;
}
export const inkOn = (c) => (contrast(c, '#ffffff') >= 4.5 ? '#ffffff' : contrast(c, '#111111') >= 4.5 ? '#111111' : contrast(c, '#ffffff') > contrast(c, '#111111') ? '#ffffff' : '#111111');
