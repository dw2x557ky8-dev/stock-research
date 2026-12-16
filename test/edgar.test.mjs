import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {periodType, lineSeries, ttm} from '../lib/facts.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {resolveCompany, normalizeTicker, getJson, profileOf} from '../sources/edgar.mjs';

const load = f => JSON.parse(fs.readFileSync(new URL(f, import.meta.url)));
const facts = load('./fixtures/companyfacts-synthetic.json');
const fm = load('../config/concepts.json');

test('period types: a year, a quarter and year-to-date columns', () => {
  assert.equal(periodType('2025-01-01', '2025-12-31'), 'FY');
  assert.equal(periodType('2025-04-01', '2025-06-30'), 'Q');
  assert.equal(periodType('2025-01-01', '2025-06-30'), 'H');
  assert.equal(periodType('2025-01-01', '2025-09-30'), '9M');
  assert.equal(periodType('2025-01-01', '2025-02-28'), null);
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

test('a proxy statement repeating a figure does not become its source', () => {
  const p = structuredClone(facts);
  p.facts['us-gaap'].NetIncomeLoss.units.USD.push({start: '2025-01-01', end: '2025-12-31', val: 120, accn: '0000000002-26-000342', fy: null, fp: null, form: 'DEF 14A', filed: '2026-04-24'});
  const fy = lineSeries(p, 'net_income', fm.lines.net_income, {cutoff: '2026-06-01T00:00:00Z'}).find(f => f.period.type === 'FY' && f.period.end === '2025-12-31');
  assert.equal(fy.source.form, '10-K');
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
  // Parts that do not add up while the filed total balances: shown, with a warning.
  const parts = structuredClone(facts);
  parts.facts['us-gaap'].Liabilities.units.USD[0].val = 1100;
  const w = buildStatements(parts, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.equal(w.lines.cash.latest.value, 300);
  assert.match(w.checks.find(c => !c.ok).warning, /filed total balances/);
  // Temporary equity closes the gap.
  parts.facts['us-gaap'].TemporaryEquityCarryingAmountAttributableToParent = {units: {USD: [{end: '2025-12-31', val: 100, accn: '0000000001-25-000012', fy: 2025, fp: 'FY', form: '10-K', filed: '2026-02-20'}]}};
  assert.ok(buildStatements(parts, fm, {cutoff: '2026-03-01T00:00:00Z'}).checks.every(c => c.ok));
  // Assets that do not equal the filed total: the balance sheet is hidden with the reason.
  const bad = structuredClone(facts);
  bad.facts['us-gaap'].LiabilitiesAndStockholdersEquity.units.USD[0].val = 2500;
  const s = buildStatements(bad, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.equal(s.lines.cash.latest.available, false);
  assert.match(s.lines.cash.latest.reason, /fails identity:assets=liabilities\+equity\(total\)/);
});

test('quarters come from year-to-date columns, and old values are not shown as latest', () => {
  const ytd = structuredClone(facts);
  const r = (val, start, end, accn, filed, fp) => ({start, end, val, accn, fy: 2025, fp, form: fp === 'FY' ? '10-K' : '10-Q', filed});
  ytd.facts['us-gaap'].NetCashProvidedByUsedInOperatingActivities = {units: {USD: [
    r(50, '2025-01-01', '2025-03-31', '0000000001-25-000002', '2025-05-01', 'Q1'), r(110, '2025-01-01', '2025-06-30', '0000000001-25-000005', '2025-08-01', 'Q2'),
    r(180, '2025-01-01', '2025-09-30', '0000000001-25-000008', '2025-11-01', 'Q3'), r(260, '2025-01-01', '2025-12-31', '0000000001-25-000012', '2026-02-20', 'FY')]}};
  const s = buildStatements(ytd, fm, {cutoff: '2026-03-01T00:00:00Z'});
  const q = s.lines.operating_cash_flow.series.filter(f => f.period.type === 'Q').map(f => f.value);
  assert.deepEqual(q, [50, 60, 70, 80]);
  assert.match(s.lines.operating_cash_flow.series.find(f => f.period.end === '2025-06-30' && f.period.type === 'Q').calculation.formula, /^H to 2025-06-30 - Q to 2025-03-31$/);
  assert.equal(s.lines.operating_cash_flow.ttm.value, 260);
  const old = buildStatements(ytd, fm, {cutoff: '2027-06-01T00:00:00Z'});
  assert.match(old.lines.operating_cash_flow.ttm.reason, /more than 200 days before the cutoff/);
  assert.match(old.lines.cash.latest.reason, /more than 200 days before the cutoff/);
});

test('a company that changes concepts keeps its newer periods (Lockheed D&A, Jacobs revenue)', () => {
  const r = (start, end, val, form, filed) => ({start, end, val, accn: `0000000003-${filed.slice(2, 4)}-${filed.slice(5, 7)}${filed.slice(8)}`, fy: null, fp: null, form, filed});
  const f = {cik: 3, entityName: 'Switcher', facts: {'us-gaap': {
    DepreciationAndAmortization: {units: {USD: [r('2025-01-01', '2025-12-31', 1687, '10-K', '2026-01-29')]}},
    DepreciationAmortizationAndAccretionNet: {units: {USD: [r('2025-01-01', '2025-12-31', 1687, '10-K', '2026-01-29'),
      r('2026-01-01', '2026-03-29', 398, '10-Q', '2026-04-23'), r('2026-01-01', '2026-06-28', 798, '10-Q', '2026-07-23')]}},
    Revenues: {units: {USD: [r('2017-01-01', '2017-12-31', 900, '10-K', '2018-02-01')]}},
    RevenueFromContractWithCustomerIncludingAssessedTax: {units: {USD: [r('2025-01-01', '2025-12-31', 1200, '10-K', '2026-02-01')]}}}}};
  const da = lineSeries(f, 'depreciation', fm.lines.depreciation, {cutoff: '2026-12-15T00:00:00Z'});
  assert.equal(da.find(x => x.period.type === 'FY').source.concept, 'us-gaap:DepreciationAndAmortization', 'the earlier concept keeps the periods it covers');
  assert.equal(da.find(x => x.period.type === 'H').value, 798);
  const rev = lineSeries(f, 'revenue', fm.lines.revenue, {cutoff: '2026-12-15T00:00:00Z'});
  assert.deepEqual(rev.map(x => [x.period.end, x.value]), [['2017-12-31', 900], ['2025-12-31', 1200]]);
});

test('gross profit is derived where only revenue and cost of revenue are filed', () => {
  const g = structuredClone(facts);
  g.facts['us-gaap'].CostOfRevenue = {units: {USD: [{start: '2025-01-01', end: '2025-12-31', val: 600, accn: '0000000001-25-000012', fy: 2025, fp: 'FY', form: '10-K', filed: '2026-02-20'}]}};
  const gp = buildStatements(g, fm, {cutoff: '2026-03-01T00:00:00Z'}).lines.gross_profit.series.find(f => f.period.type === 'FY' && f.period.end === '2025-12-31');
  assert.equal(gp.value, 500);
  assert.equal(gp.calculation.formula, 'revenue - cost_of_revenue');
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

test('SEC requests need a contact User-Agent and record a hash', async () => {
  await assert.rejects(getJson('https://data.sec.gov/x', {userAgent: 'anon'}), /contact email/);
  const fetch = async (url, o) => { assert.equal(o.headers['user-agent'], 'Me me@x.org'); return {ok: true, arrayBuffer: async () => Buffer.from('{"cik":1,"name":"X","sic":"3571"}')}; };
  const r = await getJson('https://data.sec.gov/x', {userAgent: 'Me\nme@x.org \n', fetch});
  assert.equal(r.artifact.sha256.length, 64);
  assert.equal(profileOf(r.json, r.artifact).sic, 3571);
});

test('10-Ks are listed newest first, and the one before the latest can be fetched for comparison', async () => {
  const {annualReports, annualReportHtml} = await import('../sources/edgar.mjs');
  const sub = {filings: {recent: {form: ['10-Q', '10-K', '10-K/A', '10-K'], accessionNumber: ['q', '0002-26-1', '0002-25-9', '0001-25-1'],
    filingDate: ['2026-11-01', '2026-02-01', '2025-06-01', '2025-02-01'], reportDate: ['2026-09-30', '2025-12-31', '2024-12-31', '2024-12-31'], primaryDocument: ['q.htm', 'a.htm', 'b.htm', 'c.htm']}}};
  assert.deepEqual(annualReports(sub).map(f => f.accession), ['0002-26-1', '0001-25-1']);
  const seen = [];
  const fetch = async url => { seen.push(url); return {ok: true, arrayBuffer: async () => Buffer.from('<p>x</p>')}; };
  const prior = await annualReportHtml('123', sub, {fetch, which: 1, userAgent: 'test'});
  assert.equal(prior.source.accession, '0001-25-1');
  assert.match(seen[0], /data\/123\/0001251\/c\.htm$/);
  assert.match((await annualReportHtml('123', sub, {fetch, which: 2})).reason, /No earlier 10-K/);
});

test('an older 10-K pushed out of the recent list is found on the first older page', async () => {
  const {annualReportHtml} = await import('../sources/edgar.mjs');
  const sub = {filings: {recent: {form: ['10-K', '424B2'], accessionNumber: ['0002-26-1', 'n'], filingDate: ['2026-02-13', '2026-01-02'], reportDate: ['2025-12-31', ''], primaryDocument: ['a.htm', 'n.htm']},
    files: [{name: 'CIK0000000123-submissions-001.json', filingFrom: '2025-12-01', filingTo: '2026-01-01'}, {name: 'CIK0000000123-submissions-002.json', filingFrom: '2025-01-01', filingTo: '2025-03-01'}]}};
  const older = {form: ['10-K'], accessionNumber: ['0001-25-1'], filingDate: ['2025-02-14'], reportDate: ['2024-12-31'], primaryDocument: ['b.htm']};
  const fetch = async url => /submissions-002/.test(url) ? {ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify(older))} : {ok: true, arrayBuffer: async () => Buffer.from('<p>x</p>')};
  const prior = await annualReportHtml('123', sub, {fetch, which: 1, userAgent: 'test test@example.com'});
  assert.equal(prior.source.accession, '0001-25-1');
});

test('FM-10: a year-long column in a 10-Q is a trailing twelve months, not a fiscal year', () => {
  const row = (start, end, val, form, fp, filed) => ({start, end, val, form, fp, filed, accn: `0000000001-${filed}`, fy: 2026});
  const f = {cik: 1, facts: {'us-gaap': {NetIncomeLoss: {units: {USD: [
    row('2025-01-01', '2025-12-31', 100, '10-K', 'FY', '2026-02-01'),
    row('2025-04-01', '2026-03-31', 120, '10-Q', 'Q1', '2026-04-30'),
    row('2026-01-01', '2026-03-31', 30, '10-Q', 'Q1', '2026-04-30')]}}}}};
  const s = lineSeries(f, 'net_income', fm.lines.net_income, {cutoff: '2026-06-01T00:00:00Z'});
  assert.deepEqual(s.filter(x => x.period.type === 'FY').map(x => x.period.end), ['2025-12-31']);
  assert.equal(s.find(x => x.period.type === 'Q').value, 30);
});
