import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {periodType, lineSeries, ttm} from '../lib/facts.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {resolveCompany, normalizeTicker, sectorOf, getJson, profileOf} from '../sources/edgar.mjs';

const load = f => JSON.parse(fs.readFileSync(new URL(f, import.meta.url)));
const facts = load('./fixtures/companyfacts-synthetic.json');
const fm = load('../config/concepts.json');
const sectors = load('../config/sectors.json');

test('period types: a year, a quarter, and year-to-date columns skipped', () => {
  assert.equal(periodType('2025-01-01', '2025-12-31'), 'FY');
  assert.equal(periodType('2025-04-01', '2025-06-30'), 'Q');
  assert.equal(periodType('2025-01-01', '2025-06-30'), null);
});

test('only filings before the cutoff count, and a restatement replaces the earlier value', () => {
  const before = lineSeries(facts, 'revenue', fm.lines.revenue, {cutoff: '2026-01-01T00:00:00Z'});
  assert.equal(before.find(f => f.period.end === '2024-12-31').value, 1000);
  assert.ok(!before.some(f => f.period.end === '2025-12-31'), 'FY2025 was filed after the cutoff');
  const after = lineSeries(facts, 'revenue', fm.lines.revenue, {cutoff: '2026-03-01T00:00:00Z'});
  const fy24 = after.find(f => f.period.end === '2024-12-31');
  assert.equal(fy24.value, 990);
  assert.deepEqual(fy24.superseded, [{value: 1000, accession: '0000000001-24-000010', filed: '2025-02-20'}]);
  assert.match(fy24.source.url, /edgar\/data\/1\/000000000125000012\/$/);
});

test('fourth quarter derived from the 10-K, then TTM from four quarters', () => {
  const s = buildStatements(facts, fm, {cutoff: '2026-03-01T00:00:00Z', artifact: {sha256: 'a'.repeat(64), retrieved_at: '2026-12-13T00:00:00Z'}});
  const q4 = s.lines.revenue.series.find(f => f.period.type === 'Q' && f.period.end === '2025-12-31');
  assert.equal(q4.value, 1100 - 260 - 270 - 280);
  assert.equal(q4.calculation.formula, 'FY - (Q1 + Q2 + Q3)');
  assert.equal(q4.inputs.length, 4);
  assert.equal(s.lines.revenue.ttm.value, 1100);
  assert.equal(s.lines.revenue.ttm.period.end, '2025-12-31');
  assert.equal(s.lines.revenue.series[0].source.artifact_sha256, 'a'.repeat(64));
});

test('TTM rolls forward with a new quarter, losses are allowed for income', () => {
  const s = buildStatements(facts, fm, {cutoff: '2026-06-01T00:00:00Z'});
  assert.equal(s.lines.revenue.ttm.value, 270 + 280 + 290 + 300);
  assert.equal(s.lines.net_income.ttm.value, 27 + 28 + 40 - 40);
});

test('share classes on the cover page are summed and say so', () => {
  const s = buildStatements(facts, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.equal(s.lines.shares_outstanding.latest.value, 100);
  assert.match(s.lines.shares_outstanding.latest.note, /2 share classes/);
});

test('the balance sheet identity is checked; a failure hides the balance sheet with the reason', () => {
  const ok = buildStatements(facts, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.ok(ok.checks.every(c => c.ok), JSON.stringify(ok.checks));
  assert.equal(ok.lines.cash.latest.value, 300);
  const bad = structuredClone(facts);
  bad.facts['us-gaap'].Liabilities.units.USD[0].val = 1500;
  const s = buildStatements(bad, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.equal(s.lines.cash.latest.available, false);
  assert.match(s.lines.cash.latest.reason, /fails identity:assets=liabilities\+equity/);
});

test('a company with no filings yet is unavailable with reasons, never null', () => {
  const s = buildStatements({cik: 2, entityName: 'New Listing', facts: {}}, fm, {cutoff: '2026-12-13T00:00:00Z'});
  assert.equal(s.lines.revenue.ttm.available, false);
  assert.ok(s.lines.revenue.ttm.reason);
  assert.equal(s.lines.total_assets.latest.available, false);
  assert.ok(!JSON.stringify(s).includes('null'));
});

test('negative revenue is rejected with a reason', () => {
  const bad = structuredClone(facts);
  bad.facts['us-gaap'].Revenues.units.USD[0].val = -5;
  const s = lineSeries(bad, 'revenue', fm.lines.revenue, {cutoff: '2025-03-01T00:00:00Z'});
  assert.equal(s.length, 1);
  assert.equal(buildStatements(bad, fm, {cutoff: '2025-03-01T00:00:00Z'}).lines.revenue.series[0].available, false);
});

test('ticker and name lookup', () => {
  const tickers = {0: {cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.'}, 1: {cik_str: 1067983, ticker: 'BRK-B', title: 'BERKSHIRE HATHAWAY INC'},
    2: {cik_str: 1652044, ticker: 'GOOG', title: 'Alphabet Inc.'}, 3: {cik_str: 1652044, ticker: 'GOOGL', title: 'Alphabet Inc.'}};
  assert.equal(normalizeTicker(' brk.b '), 'BRK-B');
  assert.deepEqual(resolveCompany(tickers, 'brk.b'), {available: true, cik: '0001067983', ticker: 'BRK-B', name: 'BERKSHIRE HATHAWAY INC'});
  assert.equal(resolveCompany(tickers, 'apple').ticker, 'AAPL');
  assert.equal(resolveCompany(tickers, 'alphabet').suggestions.length, 2);
  assert.match(resolveCompany(tickers, 'ZZZZ').reason, /No SEC-registered company/);
});

test('sector from SIC, with overrides', () => {
  assert.equal(sectorOf({sic: 3571}, sectors).id, 'technology');
  assert.equal(sectorOf({sic: 6331}, sectors).id, 'financials');
  assert.equal(sectorOf({sic: 1000}, sectors).id, 'materials');
  assert.equal(sectorOf({sic: 2834}, sectors).id, 'health_care');
  assert.equal(sectorOf({sic: 6798}, sectors).id, 'real_estate');
  assert.equal(sectorOf({sic: 7370}, sectors, {sector: 'communication', why: 'ads'}).basis, 'override');
  assert.equal(sectorOf({sic: 9995}, sectors).available, false);
  assert.ok(sectors.sic.every(([, , id]) => sectors.sectors.some(s => s.id === id)), 'every SIC range names a known sector');
});

test('SEC requests need a contact User-Agent and record a hash', async () => {
  await assert.rejects(getJson('https://data.sec.gov/x', {userAgent: 'anon'}), /contact email/);
  const fetch = async (url, o) => { assert.equal(o.headers['user-agent'], 'Me me@x.org'); return {ok: true, arrayBuffer: async () => Buffer.from('{"cik":1,"name":"X","sic":"3571"}')}; };
  const r = await getJson('https://data.sec.gov/x', {userAgent: 'Me\nme@x.org \n', fetch});
  assert.equal(r.artifact.sha256.length, 64);
  assert.equal(profileOf(r.json, r.artifact).sic, 3571);
});
