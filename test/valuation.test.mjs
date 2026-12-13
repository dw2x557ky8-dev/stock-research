import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkPrices, latestPrice, totalReturns, closeOn} from '../lib/prices.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {valuation, tradedShares} from '../lib/valuation.mjs';
import {loadMacroSnapshotFile} from '../sources/macro.mjs';
import {getPrices} from '../sources/tiingo.mjs';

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
  const v = valuation({statements, price, ticker: 'XMPL', sector: {id: 'technology'}, shareClasses, macro, prices});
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
  assert.match(valuation({statements, price, ticker: 'X', sector: {id: 'financials'}, shareClasses, macro}).ev_sales_ttm.reason, /not meaningful for financial/);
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
