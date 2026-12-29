import assert from 'node:assert/strict';
import test from 'node:test';
import { standing, tagText } from '../app/map/labels.js';
const LINES = ['44', '1', '2', '49', '70', '255'].map((label) => ({ label })), ROW = [['local', 0, [5]], ['frequent', 0, [0, 3, 4]], ['link1', 0, [1]]];
test('trains come first and the rest are counted', () => assert.deepEqual(tagText(ROW, LINES, new Set()), { shown: [{ label: '1', kind: 'link1' }, { label: '44', kind: 'frequent' }], more: 3 }));
test('a hidden kind leaves the tag', () => assert.deepEqual(tagText(ROW, LINES, new Set(['frequent'])), { shown: [{ label: '1', kind: 'link1' }, { label: '255', kind: 'local' }], more: 0 }));
test('nothing showing, no tag', () => assert.equal(tagText(ROW, LINES, new Set(['frequent', 'local', 'link1'])).shown.length, 0));
test('halfway along a street', () => assert.deepEqual(standing([-122300000, 47600000, 0, 2000], 111.195), [-122.3, 47.601]));
