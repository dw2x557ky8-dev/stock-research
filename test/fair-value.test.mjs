import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {earningsBase, ownGrowth, valueAt, solveReturn, solveGrowth, typicalReturn, compareWord, marketMoves, fairValueChecks} from '../lib/fair-value.mjs';
import {buildSp500, historyRow} from '../lib/sp500.mjs';
import {typicalOf} from '../lib/market.mjs';
import {loadSectorMap} from '../lib/sector-map.mjs';
import {refreshChecks} from '../lib/company.mjs';
import {buildStatements} from '../lib/statements.mjs';

const load = f => JSON.parse(fs.readFileSync(new URL(f, import.meta.url)));
const cfg = load('../config/val5.json'), fm = load('../config/concepts.json');
const macro = {available: true, provenance: {snapshot_id: 's', sha256: 'h'}, snapshot: {series: [
  {id: 'A-R1.10y', name: '10-year Treasury', unit: 'percent', value: 5, reference: '2026-12-11', available: true, observation_id: 'o1'}]}};
const longRun = {available: true, name: 'Long-run nominal GDP growth (CBO)', value: 3.65, period: {start: '2036', end: '2056'}};
const CUT = '2026-06-01T00:00:00Z', near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} is not near ${b}`);
const fy = (y, value) => ({available: true, value, unit: 'USD', period: {type: 'FY', start: `${y}-01-01`, end: `${y}-12-31`}});
const run3 = v => [2023, 2024, 2025].map((y, i) => fy(y, Array.isArray(v) ? v[i] : v)).filter(f => f.value !== null);
// Sales grow `g` a year for 11 years to 2025, unless given.
function lines({ni = 100, da = 30, capex = 20, g = 0.08, sales = [...Array(11)].map((_, i) => 1000 * (1 + g) ** i)} = {}) {
  return {net_income: {series: run3(ni)}, depreciation: {series: run3(da)}, capex: {series: run3(capex)}, revenue: {series: sales.map((v, i) => fy(2026 - sales.length + i, v))}, gross_profit: {series: []}};
}
const typical = {available: true, value: 8, unit: 'percent a year', period: {end: '2026-05-29'}, coverage: {companies: 317, companies_total: 402}};
const run = (o = {}) => fairValueChecks({statements: {lines: lines(o), cutoff: CUT}, part1: {metrics: []}, macro, longRun, typical: 'typical' in o ? o.typical : typical, previous: o.previous,
  valuation: {market_cap: {available: true, value: (o.price ?? 25) * 100}}, price: {available: true, close: o.price ?? 25, date: '2026-05-29'}}, cfg);

test('the earnings base averages 3 fiscal years of net income + D&A - the smaller of capital spending and D&A', () => {
  const b = earningsBase(lines({ni: [90, 100, 140], da: [30, 30, 30], capex: [20, 60, 30]}), cfg, CUT);
  assert.deepEqual(b.years.map(y => y.value), [100, 100, 140]);
  near(b.value, 340 / 3); near(b.all_capex_value, 310 / 3); near(b.capex_to_depreciation, 110 / 90);
  assert.deepEqual(earningsBase(lines({ni: [-5, 100, 100]}), cfg, CUT).loss_years, ['2023-12-31']);
  assert.match(earningsBase(lines({ni: [null, 100, 100]}), cfg, CUT).reason, /Only 2 fiscal years/);
  assert.match(earningsBase(lines({capex: [20, null, 20]}), cfg, CUT).reason, /No capital spending filed for the fiscal year ending 2024-12-31/);
  assert.match(earningsBase(lines(), cfg, '2027-09-01T00:00:00Z').reason, /too long ago/);
});

test('own growth is the lower of the 5-year rate and the 10-year trend, capped at 15%', () => {
  const steady = ownGrowth(lines({g: 0.08}), cfg, CUT);
  near(steady.value, 8); assert.equal(steady.trend.years, 10);
  // Flat for five years, then 20% a year: the trend is lower than the 5-year rate and is used.
  const late = ownGrowth(lines({sales: [100, 100, 100, 100, 100, 100, 120, 144, 172.8, 207.4, 248.8]}), cfg, CUT);
  near(late.five_year.value, 20, 0.05); assert.equal(late.basis, 'trend'); assert.ok(late.value < 12 && late.value === late.trend.value);
  // Fast for five years, then flat: the 5-year rate is lower.
  assert.equal(ownGrowth(lines({sales: [100, 120, 144, 173, 207, 249, 249, 249, 249, 249, 249]}), cfg, CUT).basis, 'five_year');
  const fast = ownGrowth(lines({g: 0.6}), cfg, CUT);
  assert.equal(fast.value, 15); assert.equal(fast.capped, true); near(fast.uncapped, 60);
  assert.match(ownGrowth(lines({sales: [100, 110, 120]}), cfg, CUT).reason, /5 years before/);
});

test('the return offered is the rate that turns the future earnings into the market value', () => {
  // With growth at the long-run rate throughout, the worth is a plain growing perpetuity: value = base x (1 + g) / (r - g).
  near(valueAt(100, 0.0365, 0.0365, 0.09), 100 * 1.0365 / (0.09 - 0.0365), 1e-6);
  near(solveReturn(100, 3.65, 3.65, 100 * 1.0365 / (0.09 - 0.0365), cfg), 9, 1e-6);
  const r = run();
  near(r.return_offered.value, solveReturn(110, 8, 3.65, 2500, cfg));
  near(valueAt(110, 0.08, 0.0365, r.return_offered.value / 100), 2500, 5);
  near(r.over_treasury.value, r.return_offered.value - 5);
  assert.ok(run({price: 50}).return_offered.value < r.return_offered.value, 'a higher price offers less');
  assert.equal(solveReturn(-1, 8, 3.65, 100, cfg), undefined);
});

test('growth needed and worth are the same equation at the typical return', () => {
  const r = run();
  near(valueAt(110, r.growth_needed.value / 100, 0.0365, 0.08), 2500, 5);
  near(r.worth.value, valueAt(110, 0.08, 0.0365, 0.08) / 100);
  // At its worth, a company offers the typical return and needs exactly its own growth.
  const at = run({price: r.worth.value});
  near(at.return_offered.value, 8); near(at.growth_needed.value, 8, 0.05); assert.equal(at.word.word, 'near');
  assert.deepEqual(solveGrowth(110, 8, 3.65, 1, cfg), {below: -60}); assert.deepEqual(solveGrowth(1, 8, 3.65, 1e9, cfg), {above: 150});
});

test('a word changes only when the gap passes the line by an extra half point', () => {
  const w = (gap, before) => compareWord(gap, before, cfg);
  assert.deepEqual([1.2, 1, 0, -1, -1.2].map(g => w(g).word), ['above', 'near', 'near', 'near', 'below']);
  assert.deepEqual(w(0.6, 'above'), {word: 'above', held: true}); assert.deepEqual(w(0.5, 'above'), {word: 'near'});
  assert.deepEqual(w(1.5, 'near'), {word: 'near', held: true}); assert.deepEqual(w(1.51, 'near'), {word: 'above'});
  assert.deepEqual(w(-0.6, 'below'), {word: 'below', held: true}); assert.deepEqual(w(-0.4, 'below'), {word: 'near'});
  assert.deepEqual(w(-1.2, 'above'), {word: 'below'}); assert.deepEqual(w(2, 'above'), {word: 'above'});
  // Through a build: the word carries over, only from the same rules, and survives a night without a comparison.
  const price = 25 * 1.0, gap = run({price}).gap.value, t = {...typical, value: Number((8 + gap - 1.3).toFixed(2))};
  assert.equal(run({typical: t}).word.word, 'above');
  assert.equal(run({typical: t, previous: {word: 'near', method: 'VAL-5'}}).word.word, 'near');
  assert.equal(run({typical: t, previous: {word: 'near', method: 'VAL-4.3'}}).word.word, 'above');
  const none = run({typical: {available: false, reason: 'No batch'}, previous: {word: 'near', method: 'VAL-5'}});
  assert.equal(none.word.available, false); assert.equal(none.word.word, 'near');
  assert.equal(none.return_offered.available, true); assert.equal(none.over_treasury.available, true);
  assert.equal(none.worth.available, false); assert.equal(none.growth_needed.available, false);
});

test('special cases: no history, no steady profit, and the four warnings', () => {
  assert.equal(run({ni: [null, 100, 100]}).state, 'not enough history');
  const loss = run({ni: -100}); assert.equal(loss.state, 'no steady profit to value'); assert.equal(loss.return_offered.available, false);
  const ids = o => run(o).warnings.map(w => w.id);
  assert.deepEqual(ids(), []);
  assert.deepEqual(ids({price: 5}), ['high_return']);
  assert.deepEqual(ids({ni: [-10, 200, 200]}), ['loss']);
  assert.deepEqual(ids({sales: [100, 100, 100, 100, 100, 100, 120, 144, 172.8, 207.4, 248.8]}), ['growth_gap']);
  const heavy = run({capex: 60});
  assert.deepEqual(heavy.warnings.map(w => w.id), ['capex']);
  near(heavy.all_capex_return.value, solveReturn(70, 8, 3.65, 2500, cfg)); assert.ok(heavy.all_capex_return.value < heavy.return_offered.value);
  const w = heavy.all_capex_worth;
  near(w.value, heavy.worth.value * 70 / heavy.earnings_base.value, 0.02);
  assert.match(heavy.warnings.find(x => x.id === 'capex').text, new RegExp(`fair value about \\$${w.value < 20 ? w.value.toFixed(2) : Math.round(w.value)}\\.`));
  assert.equal(run({capex: 500}).all_capex_worth.available, false);
  assert.equal(run({capex: 45}).all_capex_worth, undefined);
  assert.equal(run({capex: 45}).all_capex_return, undefined, 'exactly 1.5 times is not over it');
  assert.equal(run({capex: 500}).all_capex_return.available, false);
});

test('the risk line is the slope of daily returns against the S&P 500 fund', () => {
  const days = [...Array(600)].map((_, i) => new Date(Date.UTC(2024, 0, 1) + i * 864e5).toISOString().slice(0, 10));
  const series = k => { let c = 100; return days.map((date, i) => ({date, adj_close: (c *= 1 + k * (i % 2 ? 0.01 : -0.009))})); };
  const spy = series(1);
  const high = marketMoves(series(1.5), spy, cfg);
  near(high.value, 1.5); assert.equal(high.word, 'more'); assert.equal(high.days, 504);
  assert.equal(marketMoves(series(0.4), spy, cfg).word, 'less'); assert.equal(marketMoves(series(1), spy, cfg).word, 'same');
  assert.match(marketMoves(series(1).slice(-300), spy, cfg).reason, /Only 299 shared/);
  assert.match(marketMoves(series(1), spy.slice(0, 500), cfg).reason, /stop well before/);
  assert.equal(marketMoves(series(1), undefined, cfg).available, false);
});

test('the typical return is the median across S&P 500 companies outside finance, one row a company', () => {
  assert.match(typicalReturn([{value: 8}], 1, cfg).reason, /200 needed/);
  const small = {...cfg, typical: {...cfg.typical, min_companies: 2}};
  assert.equal(typicalReturn([{value: 6}, {value: 9}, {value: 20}, {value: undefined}], 5, small).value, 9);
  assert.equal(typicalReturn([{value: 6}, {value: 9}], 2, small).value, 7.5);
  const ok = v => ({available: true, value: v}), cik = n => String(n).padStart(10, '0');
  const co = [[1, 'A', 3571, 25], [1, 'A2', 3571, 25], [2, 'B', 3571, 40], [3, 'BANK', 6021, 10], [4, 'LOSS', 3571, 10], [5, 'NOHIST', 3571, 10]];
  const rec = (ticker, base = ok(110)) => ({fair_value: {ticker, base, growth: ok(8), shares: ok(100)}});
  const s = buildSp500({holdings: {as_of: 'd', holdings: co.map(([, ticker,, price]) => ({ticker, name: ticker, weight: price, shares_held: 1}))}, tickers: Object.fromEntries(co.map(([c, ticker], i) => [i, {ticker, cik_str: c}])),
    companies: new Map([[cik(1), rec('A')], [cik(2), rec('B')], [cik(3), rec('BANK')], [cik(4), rec('LOSS', ok(-5))], [cik(5), rec('NOHIST', {available: false, reason: 'No history'})]]),
    quotes: new Map(co.map(([, t,, price]) => [t, {available: true, price, time: '2026-05-29T21:00:00Z'}])), profiles: new Map(co.map(([c,, sic]) => [cik(c), {sic}])),
    sectors: loadSectorMap(new URL('..', import.meta.url).pathname), today: '2026-06-01', fairValue: {cfg: small, longRun}});
  const t = s.typical_return;
  assert.equal(t.coverage.companies_total, 4, 'the bank is not counted, and two share classes count once');
  assert.deepEqual(t.left_out.map(x => x.ticker), ['LOSS', 'NOHIST']);
  near(t.value, (solveReturn(110, 8, 3.65, 2500, cfg) + solveReturn(110, 8, 3.65, 4000, cfg)) / 2);
  assert.equal(historyRow(s).typical_return, t.value);
  const sp = {available: true, latest: s, source: {sha256: 'x'}};
  assert.equal(typicalOf(sp).value, t.value); assert.equal(typicalOf(sp).period.end, '2026-05-29');
  assert.match(typicalOf({...sp, latest: {}}).reason, /next nightly run/); assert.equal(typicalOf(undefined).available, false);
});

test('FM-14: amortization is added only where the figure is depreciation alone', () => {
  const row = (start, end, val, form = '10-K', filed = '2026-02-20') => ({start, end, val, accn: `a-${filed}`, form, filed, fy: 2025, fp: 'FY'});
  const build = concepts => buildStatements({cik: 1, entityName: 'X', facts: {'us-gaap': Object.fromEntries(Object.entries(concepts).map(([k, v]) => [k, {units: {USD: v}}]))}}, fm, {cutoff: CUT}).lines.depreciation;
  const year = ['2025-01-01', '2025-12-31'], half = ['2025-01-01', '2025-06-30'], h26 = ['2026-01-01', '2026-03-31'];
  const at = (l, end) => l.series.find(f => f.period.end === end);
  const both = build({Depreciation: [row(...year, 50), row(...half, 24, '10-Q')], AmortizationOfIntangibleAssets: [row(...year, 700), row(...half, 340, '10-Q')]});
  assert.equal(at(both, year[1]).value, 750); assert.equal(at(both, half[1]).value, 364);
  assert.deepEqual(at(both, year[1]).inputs.map(i => i.source.concept), ['us-gaap:Depreciation', 'us-gaap:AmortizationOfIntangibleAssets']);
  // The combined tag already includes amortization.
  assert.equal(at(build({DepreciationDepletionAndAmortization: [row(...year, 750)], Depreciation: [row(...year, 50)], AmortizationOfIntangibleAssets: [row(...year, 700)]}), year[1]).value, 750);
  // Interim periods follow their year: withheld when only the year has the amortization, as filed when only they do.
  const annual = build({Depreciation: [row(...year, 50), row(...h26, 12, '10-Q', '2026-05-01')], AmortizationOfIntangibleAssets: [row(...year, 700)]});
  assert.equal(at(annual, h26[1]).available, false); assert.equal(at(annual, year[1]).value, 750);
  const interim = build({Depreciation: [row(...year, 50), row(...half, 24, '10-Q')], AmortizationOfIntangibleAssets: [row(...half, 340, '10-Q')]});
  assert.equal(at(interim, half[1]).value, 24); assert.equal(at(interim, year[1]).value, 50);
});

test('a company kept without new prices gets its checks under the current rules', () => {
  const kept = {part3: {checks: {method: 'VAL-4.3', verdict: 'fair'}}, price: {available: false, reason: 'No prices'}, valuation: {available: false, reason: 'No prices'}, chart: []};
  const input = {ticker: 'X', profile: {cik: '0000000001', name: 'X', sic: 3571}, companyFacts: {cik: 1, entityName: 'X', facts: {'us-gaap': {}}}, factsArtifact: {}, macro};
  const options = {fm, sectors: loadSectorMap(new URL('..', import.meta.url).pathname), shareClasses: load('../config/share-classes.json'), coverage: load('../config/coverage.json'), cutoff: '2026-12-28T00:00:00Z', part1: load('../config/part1.json'), val5: cfg};
  refreshChecks(kept, input, options);
  assert.equal(kept.part3.checks.method, cfg.version); assert.equal(kept.part3.checks.verdict, undefined);
  const bank = {part3: {finance: {}}}; refreshChecks(bank, input, options); assert.deepEqual(bank, {part3: {finance: {}}});
});

test('FM-15: capital spending tags approved for named companies are read only for them', () => {
  const row = (start, end, val, form = '10-K') => ({start, end, val, accn: `a-${end}`, form, filed: form === '10-K' ? `${Number(end.slice(0, 4)) + 1}-02-20` : `${end.slice(0, 4)}-11-20`});
  const build = (cik, concepts) => buildStatements({cik, entityName: 'X', facts: {'us-gaap': Object.fromEntries(Object.entries(concepts).map(([k, v]) => [k, {units: {USD: v}}]))}}, fm, {cutoff: '2026-12-28T00:00:00Z'}).lines.capex.series.filter(f => f.available);
  const y24 = ['2024-01-01', '2024-12-31'], y25 = ['2025-01-01', '2025-12-31'], nine = ['2025-01-01', '2025-09-30'];
  const LLY = 59478, URI = 1067701, AAPL = 320193, other = {PaymentsToAcquireOtherPropertyPlantAndEquipment: [row(...y25, 7841)]};
  assert.equal(build(LLY, other)[0].value, 7841);
  assert.equal(build(AAPL, other).length, 0);
  // The usual tag still wins where both are filed.
  assert.equal(build(LLY, {...other, PaymentsToAcquirePropertyPlantAndEquipment: [row(...y25, 9000)]})[0].value, 9000);
  // The segment figure: only the missing fiscal year, and no quarter worked out from it.
  const seg = {PaymentsToAcquireProductiveAssets: [row(...y24, 4130), row(...nine, 3000, '10-Q')], SegmentExpenditureAdditionToLongLivedAssets: [row(...y24, 4000), row(...y25, 4568), row(...nine, 1, '10-Q')]};
  assert.deepEqual(build(URI, seg).map(f => [f.period.type, f.value]), [['FY', 4130], ['9M', 3000], ['FY', 4568]]);
  assert.equal(build(AAPL, seg).some(f => f.value === 4568), false);
});
