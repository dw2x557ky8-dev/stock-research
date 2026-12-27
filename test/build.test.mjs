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
    const r = spawnSync(process.execPath, ['scripts/run.mjs', '--fixture', '--out', out, '--cutoff', '2026-06-01T00:00:00Z'], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname});
    assert.equal(r.status, 0, r.stderr);
    const snap = JSON.parse(fs.readFileSync(path.join(out, 'research-snapshot.json')));
    assert.deepEqual(checkResearchSnapshot(snap), []);
    assert.equal(snap.schema, 'research-snapshot/1');
    assert.equal(snap.lineage.macro.available, true);
    assert.equal(snap.lineage.methods.valuation, 'VAL-1');
    const tech = snap.sectors.find(s => s.id === 'buseq');
    assert.deepEqual(tech.members, ['XMPL']);
    assert.equal(tech.rollups.pe_aggregate.members_used, 1);
    assert.equal(tech.macro[0].id, 'rates');
    assert.equal(snap.sectors.find(s => s.id === 'enrgy').rollups.available, false);
    const c = JSON.parse(fs.readFileSync(path.join(out, 'data/companies/XMPL.json')));
    assert.equal(c.backdrop.sector.id, 'buseq');
    // The home list, the sector list and the sector median show the company page's own P/E.
    const own = c.part3.own_pe, pe = own.available ? own.current : c.valuation.pe_ttm, read = f => JSON.parse(fs.readFileSync(path.join(out, f)));
    assert.deepEqual(read('data/index.json').companies.find(x => x.ticker === 'XMPL').pe_ttm, pe);
    assert.deepEqual(read('data/sectors/buseq.json').companies[0].pe_ttm, pe);
    assert.equal(tech.rollups.pe_median.value, pe.available ? pe.value : undefined);
    assert.ok(c.chart.length > 100);
    assert.ok(fs.existsSync(path.join(out, 'index.html')) && fs.existsSync(path.join(out, 'macro-snapshot.json')));
    for (const f of ['research-snapshot.json', 'data/index.json', 'data/companies/XMPL.json', 'data/sectors/buseq.json'])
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

test('chart prices carry a 200-day average of daily adjusted closes (PX-1)', async () => {
  const {chartPrices, SMA_DAYS} = await import('../lib/company.mjs');
  const rows = [...Array(900)].map((_, i) => ({date: new Date(Date.UTC(2020, 0, 1) + i * 864e5).toISOString().slice(0, 10), close: i + 1, adj_close: i + 1}));
  const pts = chartPrices(rows);
  assert.equal(pts.find(p => p[0] === rows[SMA_DAYS - 2].date)?.length ?? 3, 3, 'no average before 200 days');
  const last = pts.at(-1);
  assert.equal(last[3], (900 + 901 - SMA_DAYS) / 2, 'mean of the last 200 daily values');
  const weekly = pts.filter(p => p[0] < '2021-06-01' && p.length === 4)[0];
  const i = rows.findIndex(r => r.date === weekly[0]);
  assert.equal(weekly[3], (i + 1 + i + 2 - SMA_DAYS) / 2, 'weekly points keep the daily-based average');
});
