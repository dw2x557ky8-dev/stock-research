import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadSectorMap, buildSectorMap, parseFf12, sectorOf} from '../lib/sector-map.mjs';

const root = new URL('..', import.meta.url).pathname;
const map = loadSectorMap(root);
const config = JSON.parse(fs.readFileSync(new URL('../config/sectors.json', import.meta.url)));
const text = fs.readFileSync(new URL('../config/ff12/Siccodes12.txt', import.meta.url));

test('the vendored Fama-French file parses into the 12 published groups', () => {
  assert.equal(map.version, 'SM-2');
  assert.deepEqual(map.sectors.map(s => s.code), ['NoDur', 'Durbl', 'Manuf', 'Enrgy', 'Chems', 'BusEq', 'Telcm', 'Utils', 'Shops', 'Hlth', 'Money', 'Other']);
  assert.deepEqual(map.sectors.find(s => s.code === 'Enrgy').ranges, [[1200, 1399], [2900, 2999]]);
  assert.equal(map.sectors.find(s => s.code === 'Money').name, 'Finance');
  assert.equal(map.sectors.find(s => s.code === 'Other').ranges.length, 0);
  assert.equal(map.sectors.reduce((n, s) => n + s.ranges.length, 0), 49);
});

// SIC codes as filed on EDGAR, read 2026-12-14 (submissions API), and their groups by the file.
const FILED = [
  ['AAPL', 3571, 'buseq'], ['GOOG', 7370, 'buseq'], ['META', 7370, 'buseq'], ['MSFT', 7372, 'buseq'], ['NVDA', 3674, 'buseq'],
  ['MP', 1000, 'other'], ['CAT', 3531, 'manuf'], ['BRK-B', 6331, 'money'], ['JPM', 6021, 'money'], ['O', 6798, 'money'],
  ['XOM', 2911, 'enrgy'], ['JNJ', 2834, 'hlth'], ['NEE', 4911, 'utils'], ['T', 4813, 'telcm'], ['WMT', 5331, 'shops'],
  ['AMZN', 5961, 'shops'], ['HD', 5211, 'shops'], ['LIN', 2810, 'chems'], ['PG', 2840, 'chems'], ['KO', 2080, 'nodur'],
];
test('filed SIC codes map to their Fama-French group, with no overrides', () => {
  for (const [t, sic, id] of FILED) {
    const s = sectorOf({sic, source: {publisher: 'SEC'}}, map);
    assert.equal(s.id, id, `${t} SIC ${sic}`);
    assert.equal(s.rule_version, 'SM-2');
    assert.equal(s.source.file_sha256, config.classification.file_sha256);
    assert.match(s.basis, new RegExp(`^SIC ${sic} `));
  }
  assert.match(sectorOf({sic: 1000}, map).basis, /outside groups 1 to 11/);
  assert.match(sectorOf({sic: 2834}, map).basis, /range 2830-2839/);
});

test('range edges and unlisted codes', () => {
  assert.equal(sectorOf({sic: 3692}, map).id, 'buseq');
  assert.equal(sectorOf({sic: 3693}, map).id, 'hlth');
  assert.equal(sectorOf({sic: 3694}, map).id, 'buseq');
  assert.equal(sectorOf({sic: 4949}, map).id, 'utils');
  assert.equal(sectorOf({sic: 4950}, map).id, 'other');
  assert.equal(sectorOf({sic: 100}, map).id, 'nodur');
  assert.equal(sectorOf({sic: 9995}, map).id, 'other');
});

test('no SIC code means no sector, never a guess', () => {
  assert.equal(sectorOf({}, map).available, false);
  assert.match(sectorOf({}, map).reason, /No SIC code/);
  assert.equal(sectorOf({sic: 12345}, map).available, false);
  assert.equal(sectorOf({sic: '3571'}, map).available, false);
});

test('a changed file, a bad line or mismatched links stop the build', () => {
  assert.throws(() => buildSectorMap(config, Buffer.concat([text, Buffer.from(' ')])), /does not match the recorded/);
  assert.throws(() => parseFf12('junk'), /not a group or a SIC range/);
  assert.throws(() => parseFf12(' 1 A  a\n          0200-0100\n'), /runs backwards/);
  const s = text.toString();
  assert.throws(() => parseFf12(s.replace('          6000-6999', '          5990-6999')), /overlap/);
  assert.throws(() => parseFf12(s.replace(/\n12 Other.*$/s, '\n')), /groups 1 to 12/);
  const links = {...config.links}; delete links.Telcm;
  assert.throws(() => buildSectorMap({...config, links}, text), /missing: Telcm/);
  assert.throws(() => buildSectorMap({...config, links: {...config.links, Tech: {modules: []}}}, text), /unknown: Tech/);
});

test('every macro link names a module the dashboard publishes', () => {
  const snap = JSON.parse(fs.readFileSync(new URL('./fixtures/macro-snapshot-2026-12-13.json', import.meta.url)));
  const ids = new Set(snap.modules.map(m => m.id));
  for (const s of map.sectors) {
    assert.ok(s.why, s.code);
    for (const m of s.modules) assert.ok(ids.has(m), `${s.code}: ${m}`);
  }
});

test('the tracked list carries no sector overrides', () => {
  const coverage = JSON.parse(fs.readFileSync(new URL('../config/coverage.json', import.meta.url)));
  assert.ok(coverage.companies.every(c => !('sector' in c)));
});
