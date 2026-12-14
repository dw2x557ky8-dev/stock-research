import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadSp500, marketCompare} from '../lib/market.mjs';

const latest = {schema: 'sp500-pe/1', method: 'VAL-3', formula: 'f', holdings_as_of: '2026-12-10', price_date: '2026-12-11', generated_at: '2026-12-11T22:00:00Z',
  index: {available: true, value: 22.78, coverage: {members: 458, members_total: 504, share_of_weight_pct: 92.32, losses: 20}, calculation: {formula: 'f', method: 'VAL-3'}},
  sectors: [{id: 'buseq', code: 'BusEq', available: true, value: 23.63, coverage: {members: 95, members_total: 97, share_of_weight_pct: 99.55, losses: 4}, calculation: {formula: 'f', method: 'VAL-3'}},
    {id: 'utils', code: 'Utils', available: false, reason: 'Only 48.91% of the weight passed its checks (80% needed)', coverage: {members: 19, members_total: 34, share_of_weight_pct: 48.91}}],
  excluded: []};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp500-'));
fs.writeFileSync(path.join(dir, 'sp500-latest.json'), JSON.stringify(latest));
fs.writeFileSync(path.join(dir, 'sp500-history.json'), JSON.stringify({rows: [{date: '2026-12-10', index: 22.5, sectors: {buseq: 23}}, {date: '2026-12-11', index: 22.78, sectors: {buseq: 23.63}}]}));

test('loads the batch and refuses a stale one', () => {
  const sp = loadSp500(dir, {cutoff: '2026-12-12T00:00:00Z'});
  assert.equal(sp.available, true); assert.equal(sp.source.sha256.length, 64);
  assert.match(loadSp500(dir, {cutoff: '2026-12-30T00:00:00Z'}).reason, /more than 7 days old/);
  assert.match(loadSp500(undefined, {cutoff: '2026-12-12T00:00:00Z'}).reason, /not loaded/);
});

test('company P/E against the index and its sector', () => {
  const sp = loadSp500(dir, {cutoff: '2026-12-12T00:00:00Z'});
  const own = {available: true, current: {available: true, value: 37.7, period: {end: '2026-12-11'}}, chart: [['2026-12-10', 37], ['2026-12-11', 37.7]]};
  const m = marketCompare(own, {id: 'buseq', code: 'BusEq', name: 'Business equipment'}, sp);
  assert.equal(m.index.value, 22.78); assert.equal(m.sector.value, 23.63);
  assert.equal(m.vs_index.value, 1.65); assert.equal(m.vs_sector.value, 1.6);
  assert.deepEqual(m.history.rows, [['2026-12-10', 22.5, 23, 37], ['2026-12-11', 22.78, 23.63, 37.7]]);
  const u = marketCompare(own, {id: 'utils', code: 'Utils'}, sp);
  assert.match(u.sector.reason, /80% needed/); assert.equal(u.vs_sector.available, false);
  const loss = marketCompare({available: true, current: {available: false, reason: 'loss'}, chart: []}, {id: 'buseq'}, sp);
  assert.match(loss.vs_index.reason, /No P\/E for the company today/);
});
