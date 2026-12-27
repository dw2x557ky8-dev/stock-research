import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkPrices, latestPrice, totalReturns, closeOn} from '../lib/prices.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {valuation, tradedShares} from '../lib/valuation.mjs';
import {loadMacroSnapshotFile} from '../sources/macro.mjs';
import {getPrices, updatePrices, joinRows, upToDate, REFRESH_DAYS} from '../sources/tiingo.mjs';
import {parseCoverShares, latestPeriodicFiling, instanceUrl} from '../sources/edgar.mjs';

const load = f => JSON.parse(fs.readFileSync(new URL(f, import.meta.url)));
const facts = load('./fixtures/companyfacts-synthetic.json');
const fm = load('../config/concepts.json');
const shareClasses = load('../config/share-classes.json');
const macro = loadMacroSnapshotFile(new URL('./fixtures/macro-snapshot-2026-12-13.json', import.meta.url).pathname);

// Synthetic weekday prices from 2019 to 2026, 10 -> about 20, with one 2:1 split.
function synthPrices() {
  const rows = []; let d = new Date('2019-01-02'), i = 0;
  while (d < new Date('2026-03-01')) {
    if (d.getUTCDay() % 6) { const close = 10 + i * 0.0055; rows.push({date: d.toISOString().slice(0, 10) + 'T00:00:00.000Z', close, adjClose: close, divCash: 0, splitFactor: 1, volume: 1000}); i++; }
    d = new Date(d.getTime() + 864e5);
  }
  return rows;
}
const artifact = {url: 'https://api.tiingo.com/tiingo/daily/xmpl/prices?startDate=1990-01-01', sha256: 'b'.repeat(64), retrieved_at: '2026-03-01T00:00:00Z'};

test('price checks reject bad rows, honour the cutoff and flag unexplained jumps', () => {
  const rows = [{date: '2025-01-02', close: 10, adjClose: 10}, {date: '2025-01-03', close: 0, adjClose: 0},
    {date: '2025-01-03', close: 20, adjClose: 20}, {date: '2025-01-06', close: 10, adjClose: 10, splitFactor: 2},
    {date: '2025-01-07', close: 10.1, adjClose: 9.5}, {date: '2025-02-01', close: 11, adjClose: 11}];
  const c = checkPrices(rows, {cutoff: '2025-01-31T00:00:00Z'});
  assert.deepEqual(c.rows.map(r => r.date), ['2025-01-02', '2025-01-03', '2025-01-06', '2025-01-07']);
  assert.deepEqual(c.rejected, [{date: '2025-01-03', reason: 'non-positive or missing price'}]);
  assert.deepEqual(c.flags.map(f => f.check), ['big-move', 'adjustment']);
  assert.equal(c.flags.find(f => f.date === '2025-01-06'), undefined, 'a 2:1 split explains the halving');
});

test('returns and latest price carry their source', () => {
  const c = checkPrices(synthPrices());
  const p = latestPrice(c, artifact);
  assert.equal(p.source.publisher, 'Tiingo');
  assert.ok(!p.source.url.includes('token'));
  const r = totalReturns(c, artifact);
  assert.ok(r['1y'].available && r['3y'].available && r['5y'].available);
  assert.equal(r['5y'].unit, 'percent a year');
  assert.equal(totalReturns(checkPrices(synthPrices().slice(-100)), artifact)['1y'].available, false);
  assert.equal(closeOn(c, '2025-12-31').date, '2025-12-31');
});

test('VAL-1 ratios from synthetic facts, with formulas and inputs', () => {
  const statements = buildStatements(facts, fm, {cutoff: '2026-03-01T00:00:00Z'});
  const prices = checkPrices(synthPrices(), {cutoff: '2026-03-01T00:00:00Z'});
  const price = latestPrice(prices, artifact);
  const v = valuation({statements, price, ticker: 'XMPL', sector: {id: 'buseq'}, shareClasses, macro, prices});
  assert.equal(v.market_cap.value, price.close * 100);
  assert.equal(v.enterprise_value.value, price.close * 100 + 500 - 300);
  assert.equal(v.pe_ttm.value, Number((price.close * 100 / 120).toFixed(4)));
  assert.equal(v.pe_ttm.calculation.method, 'VAL-1');
  assert.equal(v.pb.value, Number((price.close * 100 / 1000).toFixed(4)));
  assert.match(v.fcf_yield_ttm.reason, /No annual or quarterly/);
  assert.equal(v.dividend_yield_ttm.reason, 'No dividend payments filed');
  const spread = v.earnings_yield_spread;
  assert.equal(spread.vs_10y_nominal.inputs[1].source.series, 'A-R1.10y');
  assert.equal(spread.vs_10y_nominal.value, Number((spread.earnings_yield.value - 4.88).toFixed(4)));
  assert.equal(v.history.points.length, 1);
  assert.equal(v.history.pe.years, 1);
  assert.ok(!JSON.stringify(v).includes('null'));
});

test('financials get no enterprise value; no price means every ratio says why', () => {
  const statements = buildStatements(facts, fm, {cutoff: '2026-03-01T00:00:00Z'});
  const price = latestPrice(checkPrices(synthPrices()), artifact);
  assert.match(valuation({statements, price, ticker: 'X', sector: {id: 'money'}, shareClasses, macro}).ev_sales_ttm.reason, /not meaningful for financial/);
  const none = valuation({statements, price: {available: false, reason: 'No prices before the cutoff'}, ticker: 'X', shareClasses, macro});
  assert.equal(none.pe_ttm.reason, 'No prices before the cutoff');
});

test('Berkshire-style share classes: Class A equivalents x 1,500 for BRK-B', () => {
  const brk = structuredClone(facts); brk.cik = 1067983;
  brk.facts['us-gaap'].WeightedAverageNumberOfDilutedSharesOutstanding = {units: {shares: [{start: '2025-07-01', end: '2025-09-30', val: 1_400_000, accn: '0001067983-25-000008', fy: 2025, fp: 'Q3', form: '10-Q', filed: '2025-11-01'}]}};
  const s = buildStatements(brk, fm, {cutoff: '2026-03-01T00:00:00Z'});
  assert.equal(tradedShares(s, 'BRK-B', shareClasses).value, 2_100_000_000);
  assert.equal(tradedShares(s, 'BRK-A', shareClasses).value, 1_400_000);
  assert.equal(tradedShares(s, 'BRK-C', shareClasses).available, false);
  // No diluted count (Berkshire has no dilution): basic Class A equivalents are used instead.
  delete brk.facts['us-gaap'].WeightedAverageNumberOfDilutedSharesOutstanding;
  brk.facts['us-gaap'].WeightedAverageNumberOfSharesOutstandingBasic = {units: {shares: [{start: '2025-07-01', end: '2025-09-30', val: 1_390_000, accn: '0001067983-25-000008', fy: 2025, fp: 'Q3', form: '10-Q', filed: '2025-11-01'}]}};
  const b = tradedShares(buildStatements(brk, fm, {cutoff: '2026-03-01T00:00:00Z'}), 'BRK-B', shareClasses);
  assert.equal(b.value, 2_085_000_000);
  assert.match(b.calculation.formula, /^basic_shares x 1500/);
  // No share count at all: implied from net income / EPS per Class A share.
  delete brk.facts['us-gaap'].WeightedAverageNumberOfSharesOutstandingBasic;
  brk.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'] = [{start: '2025-01-01', end: '2025-12-31', val: 0.00008, accn: '0000000001-25-000012', fy: 2025, fp: 'FY', form: '10-K', filed: '2026-02-20'}];
  const im = tradedShares(buildStatements(brk, fm, {cutoff: '2026-03-01T00:00:00Z'}), 'BRK-B', shareClasses);
  assert.equal(Math.round(im.value), 1_500 * 1_500_000);
  assert.match(im.calculation.formula, /^implied_from_eps x 1500/);
});

test('without a cover-page share count, the latest diluted average is used and says so', () => {
  const g = structuredClone(facts);
  delete g.facts.dei;
  g.facts['us-gaap'].WeightedAverageNumberOfDilutedSharesOutstanding = {units: {shares: [{start: '2025-10-01', end: '2025-12-31', val: 120, accn: '0000000001-25-000012', fy: 2025, fp: 'FY', form: '10-K', filed: '2026-02-20'}]}};
  const t = tradedShares(buildStatements(g, fm, {cutoff: '2026-03-01T00:00:00Z'}), 'XMPL', shareClasses);
  assert.equal(t.value, 120);
  assert.match(t.note, /cover-page share count is not in SEC company facts/);
});

test('Tiingo key goes in a header, not the URL', async () => {
  const fetch = async (url, o) => { assert.ok(!url.includes('KEY')); assert.equal(o.headers.authorization, 'Token KEY'); return {ok: true, status: 200, arrayBuffer: async () => Buffer.from('[]')}; };
  const r = await getPrices('BRK-B', {apiKey: ' KEY\n', fetch});
  assert.match(r.artifact.url, /daily\/brk-b\/prices/);
  await assert.rejects(getPrices('AAPL', {}), /TIINGO_API_KEY/);
});

const COVER_XML = `<xbrl>
<xbrli:context id="c-1"><xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">0001067983</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:instant>2026-10-27</xbrli:instant></xbrli:period></xbrli:context>
<xbrli:context id="c-2"><xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">0001067983</xbrli:identifier><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassAMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2026-10-27</xbrli:instant></xbrli:period></xbrli:context>
<xbrli:context id="c-3"><xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">0001067983</xbrli:identifier><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassBMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2026-10-27</xbrli:instant></xbrli:period></xbrli:context>
<dei:EntityCommonStockSharesOutstanding contextRef="c-2" decimals="INF" unitRef="shares">500</dei:EntityCommonStockSharesOutstanding>
<dei:EntityCommonStockSharesOutstanding contextRef="c-3" decimals="INF" unitRef="shares">1000000</dei:EntityCommonStockSharesOutstanding>
</xbrl>`;

test('cover-page shares by class from an XBRL instance, converted for BRK-B; summed elsewhere', () => {
  const classes = parseCoverShares(COVER_XML);
  assert.deepEqual(classes, [{member: 'us-gaap:CommonClassAMember', value: 500, date: '2026-10-27'}, {member: 'us-gaap:CommonClassBMember', value: 1000000, date: '2026-10-27'}]);
  const cover = {available: true, classes, source: {publisher: 'SEC', kind: 'xbrl-instance', accession: 'x'}};
  const brk = structuredClone(facts); brk.cik = 1067983;
  const s = buildStatements(brk, fm, {cutoff: '2026-12-13T00:00:00Z'});
  assert.equal(tradedShares(s, 'BRK-B', shareClasses, cover).value, 500 * 1500 + 1000000);
  assert.ok(Math.abs(tradedShares(s, 'BRK-A', shareClasses, cover).value - (500 + 1000000 / 1500)) < 1e-6);
  const plain = buildStatements(facts, fm, {cutoff: '2026-12-13T00:00:00Z'});
  const t = tradedShares(plain, 'XMPL', shareClasses, cover);
  assert.equal(t.value, 1000500);
  assert.equal(t.calculation.formula, 'sum of 2 share classes on the cover page');
  // An old cover page is not used.
  assert.notEqual(tradedShares(plain, 'XMPL', shareClasses, {...cover, classes: classes.map(c => ({...c, date: '2025-01-01'}))}).value, 1000500);
});

test('latest periodic filing and its instance URL', () => {
  const sub = {filings: {recent: {form: ['8-K', '10-Q', '10-K'], accessionNumber: ['a', '0001193125-26-452412', 'c'], filingDate: ['2026-12-01', '2026-11-09', '2026-03-02'], primaryDocument: ['x.htm', 'brk-20260930.htm', 'y.htm']}}};
  const f = latestPeriodicFiling(sub);
  assert.equal(f.accession, '0001193125-26-452412');
  assert.equal(instanceUrl('0001067983', f), 'https://www.sec.gov/Archives/edgar/data/1067983/000119312526452412/brk-20260930_htm.xml');
});

// Kept price history: only new days are downloaded, and a refusal never loses what was kept.
const day = (date, close, adjClose = close, more = {}) => ({date, close, adjClose, divCash: 0, splitFactor: 1, volume: 1, ...more});
const tiingo = (reply, asked = []) => async url => { asked.push(new URL(url).searchParams.get('startDate')); const [status, body] = reply(asked.at(-1));
  return {ok: status === 200, status, arrayBuffer: async () => Buffer.from(JSON.stringify(body)), text: async () => String(body)}; };
const NOW = () => new Date('2026-12-20T00:00:00Z');
const kept = {format: 'price-history/1', ticker: 'XMPL', full_at: '2026-12-01T00:00:00Z', artifact: {url: 'old'}, rows: [day('2026-12-15', 100), day('2026-12-16', 102), day('2026-12-17', 104)]};

test('newer price rows join the kept ones, and a dividend or split restates the earlier adjusted closes', () => {
  const div = joinRows(kept.rows, [day('2026-12-16', 102, 100.98), day('2026-12-17', 104, 102.96), day('2026-12-18', 103, 103, {divCash: 1.04})]);
  assert.deepEqual(div.map(r => r.date), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
  assert.ok(Math.abs(div[0].adjClose - 99) < 1e-9);
  assert.equal(div[0].close, 100);
  assert.equal(joinRows(kept.rows, [day('2026-12-18', 105)]), undefined);          // no shared day
  assert.equal(joinRows(kept.rows, [day('2026-12-16', 51), day('2026-12-18', 52)]), undefined);   // a close was corrected
});

test('a build downloads only recent days, and the whole history when it must', async () => {
  let asked = [];
  const all = [...kept.rows, day('2026-12-18', 105)];
  const recent = await updatePrices('XMPL', kept, {apiKey: 'K', now: NOW, fetch: tiingo(() => [200, all.slice(1)], asked)});
  assert.deepEqual(asked, ['2026-12-07']);
  assert.equal(recent.rows.length, 4); assert.equal(recent.stale, undefined);
  assert.equal(recent.history.full_at, kept.full_at);
  for (const stored of [undefined, {...kept, full_at: new Date(NOW() - (REFRESH_DAYS + 1) * 864e5).toISOString()}]) {
    asked = [];
    const r = await updatePrices('XMPL', stored, {apiKey: 'K', now: NOW, fetch: tiingo(() => [200, all], asked)});
    assert.deepEqual(asked, ['1990-01-01']); assert.equal(r.history.full_at, NOW().toISOString());
  }
  asked = [];   // corrected close: read again in full
  await updatePrices('XMPL', kept, {apiKey: 'K', now: NOW, fetch: tiingo(from => [200, from === '1990-01-01' ? all : [day('2026-12-16', 50)]], asked)});
  assert.deepEqual(asked, ['2026-12-07', '1990-01-01']);
});

test('when Tiingo refuses, kept prices stay and the reason is given', async () => {
  const fetch = tiingo(() => [429, '{"detail":"Error: You have run over your\\n bandwidth"}']);
  const r = await updatePrices('XMPL', kept, {apiKey: 'K', now: NOW, fetch});
  assert.deepEqual(r.rows, kept.rows); assert.equal(r.artifact.url, 'old');
  assert.match(r.stale, /429 for XMPL: You have run over your bandwidth/);
  await assert.rejects(updatePrices('XMPL', undefined, {apiKey: 'K', now: NOW, fetch}), /429/);
  const empty = await updatePrices('XMPL', {...kept, full_at: '2026-01-01T00:00:00Z'}, {apiKey: 'K', now: NOW, fetch: tiingo(() => [200, []])});
  assert.equal(empty.rows.length, 3); assert.ok(empty.stale);
});

test('nothing is asked of Tiingo when no trading day has closed since the kept prices', async () => {
  const to = (date, retrieved_at) => ({...kept, artifact: {url: 'old', retrieved_at}, rows: [...kept.rows, day(date, 105)]});
  const friday = to('2026-12-18', '2026-12-18T23:50:00Z');
  const never = async () => { throw Error('asked'); };
  const r = await updatePrices('XMPL', friday, {apiKey: 'K', now: NOW, fetch: never});   // Sunday
  assert.equal(r.rows.length, 4); assert.equal(r.stale, undefined);
  assert.equal(upToDate(friday, new Date('2026-12-21T22:00:00Z')), true);     // Monday, before its prices are ready
  assert.equal(upToDate(friday, new Date('2026-12-21T23:45:00Z')), false);    // Monday's nightly build
  // Dec 25 is a holiday: asked once that night, then not again until Monday's prices.
  assert.equal(upToDate(to('2026-12-24', '2026-12-25T03:00:00Z'), new Date('2026-12-26T03:30:00Z')), false);
  assert.equal(upToDate(to('2026-12-24', '2026-12-26T03:30:00Z'), new Date('2026-12-27T14:00:00Z')), true);
});
