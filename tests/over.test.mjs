import assert from 'node:assert/strict';
import test from 'node:test';
import { lines } from '../app/map/over.js';
import { echoes, plainly } from '../app/map/stops.js';
const wide = (t) => t.length * 0.55;
test('a short name is one line, a long one breaks between words, evenly', () => { assert.deepEqual(lines('Capitol Hill', wide), ['Capitol Hill']); assert.deepEqual(lines('Terry & Mercer', wide), ['Terry & Mercer']); assert.deepEqual(lines('Westlake & 9th-Denny', wide), ['Westlake &', '9th-Denny']); });
test('the map leaves out what the line beside a station says', () => { assert.equal(plainly('Seattle Center (Monorail)'), 'Seattle Center'); assert.equal(plainly('Tukwila International Blvd (Bay 2)'), 'Tukwila International Blvd (Bay 2)'); });
test('a name that repeats the greater station beside it waits', () => {
  const a = { name: 'Westlake', at: [-122.3365, 47.6117], rank: 0 }, b = { name: 'Westlake Hub (Streetcar)', at: [-122.337, 47.6123], rank: 3 }, far = { name: 'Westlake & Mercer', at: [-122.3385, 47.6246], rank: 3 };
  assert.deepEqual([...echoes([a, b, far])], [b]);
});
