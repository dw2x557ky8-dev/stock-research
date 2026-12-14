import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkMacroSnapshot, loadMacroSnapshot, loadMacroSnapshotFile, pickNewest, sha256} from '../sources/macro.mjs';
import {macroBackdrop, macroSeries, businessDaysBetween} from '../lib/backdrop.mjs';
import {loadSectorMap} from '../lib/sector-map.mjs';

const FIXTURE = new URL('./fixtures/macro-snapshot-2026-12-13.json', import.meta.url).pathname;
const bytes = fs.readFileSync(FIXTURE);
const sectors = loadSectorMap(new URL('..', import.meta.url).pathname);
const tech = {...sectors.sectors.find(s => s.id === 'buseq'), version: sectors.version};

test('the sample snapshot passes the vendored schema', () => {
  const r = checkMacroSnapshot(bytes);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.sha256, sha256(bytes));
});

test('a hash mismatch, a wrong schema or a broken field is refused with a reason', () => {
  assert.match(checkMacroSnapshot(bytes, {expectedSha256: '0'.repeat(64)}).reason, /does not match/);
  const s = JSON.parse(bytes);
  assert.match(checkMacroSnapshot(Buffer.from(JSON.stringify({...s, schema: 'macro-snapshot/2'}))).reason, /Expected schema/);
  s.modules[0].status.tone = 'great';
  assert.match(checkMacroSnapshot(Buffer.from(JSON.stringify(s))).reason, /schema: \$\.modules\[0\]\.status\.tone/);
  assert.match(checkMacroSnapshot(Buffer.from('{')).reason, /Not valid JSON/);
});

test('unknown fields are ignored (additive-only contract)', () => {
  const s = JSON.parse(bytes); s.new_field = {x: 1}; s.modules[0].extra = true;
  assert.equal(checkMacroSnapshot(Buffer.from(JSON.stringify(s))).ok, true);
});

test('pickNewest takes the newest dated copy that has a .sha256', () => {
  const a = n => ({name: n, id: n});
  const p = pickNewest([a('snapshot-latest.json'), a('snapshot-latest.json.sha256'),
    a('snapshot-20261212T170500Z-noon.json'), a('snapshot-20261212T170500Z-noon.json.sha256'),
    a('snapshot-20261213T120456Z-latest.json')]);
  assert.equal(p.json.name, 'snapshot-20261212T170500Z-noon.json');
  assert.equal(pickNewest([a('snapshot-latest.json')]), null);
});

test('loadMacroSnapshot downloads, checks and records provenance; failures become available:false', async () => {
  const name = 'snapshot-20261213T120456Z-latest.json';
  const files = {1: bytes, 2: Buffer.from(`${sha256(bytes)}  ${name}\n`)};
  const fetch = async (url, opts) => {
    assert.match(opts.headers.authorization, /^Bearer t$/);
    if (url.endsWith('/releases/tags/macro-snapshot')) return {ok: true, json: async () => ({assets: [{id: 1, name}, {id: 2, name: name + '.sha256'}]})};
    const id = url.split('/').pop();
    return {ok: true, arrayBuffer: async () => files[id]};
  };
  const r = await loadMacroSnapshot({repo: 'o/macro-dashboard', token: 't', fetch, now: () => new Date('2026-12-13T13:00:00Z')});
  assert.equal(r.available, true, r.reason);
  assert.equal(r.provenance.asset, name);
  assert.equal(r.provenance.sha256, sha256(bytes));
  assert.equal(r.provenance.snapshot_id, JSON.parse(bytes).lineage.snapshot_id);
  files[2] = Buffer.from('0'.repeat(64));
  assert.match((await loadMacroSnapshot({repo: 'o/m', token: 't', fetch})).reason, /does not match/);
  assert.match((await loadMacroSnapshot({repo: 'o/m', token: 't', fetch: async () => ({ok: false, status: 404})})).reason, /404/);
  assert.match((await loadMacroSnapshot({repo: 'o/m', token: 't', fetch: async () => { throw Error('offline'); }})).reason, /offline/);
  assert.match((await loadMacroSnapshot({repo: 'o/m'})).reason, /not configured/);
});

test('backdrop copies the dashboard labels for the sector modules', () => {
  const macro = loadMacroSnapshotFile(FIXTURE);
  const b = macroBackdrop(macro, {sector: tech, outlookModules: sectors.outlook_modules, now: new Date('2026-12-14T15:00:00Z')});
  assert.equal(b.available, true);
  assert.equal(b.stale, undefined);
  assert.deepEqual(b.modules.map(m => m.id), ['rates', 'financial_conditions', 'growth']);
  assert.equal(b.modules[0].status.label, 'Restrictive for growth');
  assert.equal(b.headlines.nominal_spending.target, 4.5);
  assert.equal(b.outlook.length, 6);
  assert.ok(b.outlook.find(o => o.cell === 'GD').related);
  assert.ok(!b.outlook.find(o => o.cell === 'CD').related);
});

test('backdrop marks an old snapshot stale and a missing one unavailable', () => {
  const macro = loadMacroSnapshotFile(FIXTURE);
  assert.equal(macroBackdrop(macro, {now: new Date('2026-12-21T12:00:00Z')}).stale.business_days, 6);
  assert.deepEqual(macroBackdrop({available: false, reason: 'x'}), {available: false, reason: 'x'});
  assert.equal(businessDaysBetween(new Date('2026-12-11T12:00:00Z'), new Date('2026-12-14T12:00:00Z')), 1);
});

test('macroSeries cites the series and snapshot it came from', () => {
  const macro = loadMacroSnapshotFile(FIXTURE);
  const y = macroSeries(macro, 'A-R1.10y');
  assert.equal(y.available, true);
  assert.equal(y.value, 4.88);
  assert.equal(y.source.series, 'A-R1.10y');
  assert.ok(y.source.snapshot_sha256);
  assert.equal(macroSeries(macro, 'nope').available, false);
});

test('backdrop strip lists every dashboard headline in order, as published', () => {
  const macro = loadMacroSnapshotFile(FIXTURE);
  const b = macroBackdrop(macro, {outlookModules: sectors.outlook_modules, now: new Date('2026-12-14T15:00:00Z')});
  assert.deepEqual(b.strip.map(m => m.id), macro.snapshot.modules.map(m => m.id));
  const rates = macro.snapshot.modules.find(m => m.id === 'rates');
  assert.deepEqual(b.strip[0], {id: 'rates', name: rates.name, available: true, label: rates.status.label, tone: rates.status.tone, move: rates.direction.move, direction: rates.direction.label, rule_version: rates.measure.rule_version});
});
