import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkResearchSnapshot, findNulls} from '../lib/research-snapshot.mjs';

test('offline build writes a valid research-snapshot/1, company, sector and index files', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'));
  try {
    const r = spawnSync(process.execPath, ['scripts/run.mjs', '--fixture', '--out', out, '--cutoff', '2026-12-13T12:00:00Z'], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname});
    assert.equal(r.status, 0, r.stderr);
    const snap = JSON.parse(fs.readFileSync(path.join(out, 'research-snapshot.json')));
    assert.deepEqual(checkResearchSnapshot(snap), []);
    assert.equal(snap.schema, 'research-snapshot/1');
    assert.equal(snap.lineage.macro.available, true);
    assert.equal(snap.lineage.methods.valuation, 'VAL-1');
    const tech = snap.sectors.find(s => s.id === 'technology');
    assert.deepEqual(tech.members, ['XMPL']);
    assert.equal(tech.rollups.pe_aggregate.members_used, 1);
    assert.equal(tech.macro[0].id, 'rates');
    assert.equal(snap.sectors.find(s => s.id === 'energy').rollups.available, false);
    const c = JSON.parse(fs.readFileSync(path.join(out, 'data/companies/XMPL.json')));
    assert.equal(c.backdrop.sector.id, 'technology');
    assert.ok(c.chart.length > 100);
    assert.ok(fs.existsSync(path.join(out, 'index.html')) && fs.existsSync(path.join(out, 'macro-snapshot.json')));
    for (const f of ['research-snapshot.json', 'data/index.json', 'data/companies/XMPL.json', 'data/sectors/technology.json'])
      assert.deepEqual(findNulls(JSON.parse(fs.readFileSync(path.join(out, f)))), [], f);
  } finally { fs.rmSync(out, {recursive: true, force: true}); }
});

test('the contract check catches nulls and wrong shapes', () => {
  const bad = {schema: 'research-snapshot/1', generated_at: '2026-12-13T00:00:00Z', as_of: {cutoff: '2026-12-13T00:00:00Z', date: '2026-12-13', timezone: 'America/New_York'},
    lineage: {macro: {available: false, reason: 'x'}, methods: {}}, companies: [{ticker: 'aapl', cik: '1', name: 'A', available: true, price: null}], sectors: []};
  const errors = checkResearchSnapshot(bad);
  assert.ok(errors.some(e => /ticker: pattern/.test(e)));
  assert.ok(errors.some(e => /cik: pattern/.test(e)));
  assert.ok(errors.some(e => /price: null is not allowed/.test(e)));
});
