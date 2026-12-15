import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buffettChecks, durability, ownerEarnings} from '../lib/buffett.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config/val4.json', import.meta.url)));
const macro = {available: true, provenance: {snapshot_id: 's', sha256: 'h'}, snapshot: {series: [
  {id: 'A-R1.10y', name: '10-year Treasury', unit: 'percent', value: 4, reference: '2026-12-11', available: true, observation_id: 'o1'},
  {id: 'B-G1.ngdp-4q', name: 'Nominal GDP', unit: 'percent', value: 6, reference: '2026Q3', available: true, observation_id: 'o2'}]}};

const fy = (end, value) => ({available: true, value, period: {type: 'FY', end}});
const ends = ['2021-12-31', '2022-12-31', '2023-12-31', '2024-12-31', '2025-12-31'];
const ttm = value => ({available: true, value, period: {end: '2026-09-30'}});
function lines({gm = [40, 41, 42, 41, 40], ni = 100, da = 30, capex = 20} = {}) {
  return {revenue: {series: ends.map(e => fy(e, 1000))}, gross_profit: {series: ends.map((e, i) => fy(e, gm[i] * 10))},
    net_income: {ttm: ttm(ni)}, depreciation: {ttm: ttm(da)}, capex: {ttm: ttm(capex)}};
}
function part1({roic = [15, 16, 14, 18, 20], debt = 200, fcf = 100, cagr = 8} = {}) {
  return {metrics: [{id: 'roic', annual: ends.map((e, i) => fy(e, roic[i]))}, {id: 'debt', latest: ttm(debt)},
    {id: 'free_cash_flow', latest: ttm(fcf)}, {id: 'revenue', cagr5: {available: true, value: cagr, period: {end: ends[4]}}}]};
}
const longRun = {available: true, name: 'Long-run nominal GDP growth (CBO)', value: 3.65, period: {start: '2036', end: '2056'}};
const run = (o = {}) => buffettChecks({statements: {lines: lines(o)}, part1: part1(o), macro, longRun,
  valuation: {market_cap: {available: true, value: (o.price ?? 10) * 100}}, price: {available: true, close: o.price ?? 10, date: '2026-12-11'}}, cfg);

test('durability passes only when ROIC, gross margin range and debt all pass', () => {
  assert.equal(durability(lines(), part1(), cfg).state, 'durable');
  assert.equal(durability(lines(), part1({roic: [15, 10, 9, 18, 20]}), cfg).checks.roic.pass, false);
  assert.equal(durability(lines({gm: [30, 41, 42, 41, 40]}), part1(), cfg).state, 'not durable');
  // VAL-4.3: a steady climb is not wobble (the old 5-point range would have failed it).
  const climb = durability(lines({gm: [40, 42, 44, 46, 48]}), part1(), cfg).checks.margins;
  assert.equal(climb.pass, true); assert.equal(climb.value, 0); assert.equal(climb.trend_points_per_year, 2); assert.equal(climb.range_points, 8);
  const erratic = durability(lines({gm: [40, 45, 39, 46, 40]}), part1(), cfg).checks.margins;
  assert.equal(erratic.pass, false); assert.equal(erratic.failure, 'Erratic margins');
  // A steady fall of 1 point a year is not wobble but fails as shrinking margins; 0.25 a year passes.
  const fall = durability(lines({gm: [48, 47, 46, 45, 44]}), part1(), cfg).checks.margins;
  assert.equal(fall.pass, false); assert.equal(fall.failure, 'Shrinking margins'); assert.equal(fall.value, 0);
  assert.equal(durability(lines({gm: [41, 40.75, 40.5, 40.25, 40]}), part1(), cfg).checks.margins.pass, true);
  const d = durability(lines(), part1({debt: 500, fcf: 100}), cfg);
  assert.equal(d.checks.debt.value, 5);
  assert.equal(d.state, 'not durable');
  const neg = durability(lines(), part1({fcf: -1}), cfg).checks.debt;
  assert.equal(neg.pass, false);
  assert.equal(neg.value, undefined);
  assert.match(neg.note, /not positive/);
});

test('a missing check leaves durability undetermined unless another check fails', () => {
  const short = part1({roic: [15, 16, 10, 18, 20]});
  short.metrics[0].annual[0] = {available: false, reason: 'x'};
  short.metrics[0].annual[1] = {available: false, reason: 'x'};
  assert.equal(durability(lines(), short, cfg).state, 'durability not determined');
  assert.equal(durability(lines({gm: [30, 41, 42, 41, 40]}), short, cfg).state, 'not durable');
  const three = part1({roic: [15, 16, 10, 18, 20]});
  three.metrics[0].annual[0] = {available: false, reason: 'x'};
  three.metrics[0].annual[1] = {available: false, reason: 'x'};
  assert.equal(durability(lines(), three, cfg).checks.roic.available, false);
  const settledPass = part1();
  settledPass.metrics[0].annual[0] = {available: false, reason: 'x'};
  assert.equal(durability(lines(), settledPass, cfg).checks.roic.pass, true);
  const settledFail = part1({roic: [5, 6, 14, 18, 20]});
  settledFail.metrics[0].annual[4] = {available: false, reason: 'x'};
  assert.equal(durability(lines(), settledFail, cfg).checks.roic.pass, false);
});

test('the ROIC check always gives the average over the measured years', () => {
  const pass = durability(lines(), part1(), cfg).checks.roic;
  assert.equal(pass.pass, true);
  assert.equal(pass.average_percent, 16.6);
  assert.equal(pass.average_years, 5);
  const fail = durability(lines(), part1({roic: [15, 10, 9, 18, 20]}), cfg).checks.roic;
  assert.equal(fail.pass, false);
  assert.equal(fail.average_percent, 14.4);
  const three = part1({roic: [15, 16, 10, 18, 20]});
  three.metrics[0].annual[0] = {available: false, reason: 'x'};
  three.metrics[0].annual[1] = {available: false, reason: 'x'};
  const undecided = durability(lines(), three, cfg).checks.roic;
  assert.equal(undecided.available, false);
  assert.equal(undecided.average_percent, 16);
  assert.equal(undecided.average_years, 3);
});

test('owner earnings are net income plus depreciation minus all capex', () => {
  assert.equal(ownerEarnings(lines()).value, 110);
  assert.match(ownerEarnings({...lines(), depreciation: {ttm: {available: false, reason: 'not filed'}}}).reason, /depreciation/);
});

test('owner earnings subtract only maintenance capex (Greenwald): growth capex = average PP&E/sales x rise in sales', () => {
  const q = (start, end, value) => ({available: true, value, period: {type: 'Q', start, end}});
  // Prior twelve months 1000 (four quarters of 250), trailing twelve months 1200.
  const quarters = [q('2024-10-01', '2024-12-31', 250), q('2025-01-01', '2025-03-31', 250), q('2025-04-01', '2025-06-30', 250), q('2025-07-01', '2025-09-30', 250),
    q('2025-10-01', '2025-12-31', 300), q('2026-01-01', '2026-03-31', 300), q('2026-04-01', '2026-06-30', 300), q('2026-07-01', '2026-09-30', 300)];
  const withPpe = (rev, capex, ppeEnds = ends) => {
    const L = lines({capex});
    L.revenue = {series: [...ends.map(e => fy(e, 1000)), ...quarters], ttm: {available: true, value: rev, period: {start: '2025-10-01', end: '2026-09-30', type: 'TTM'}}};
    L.ppe_net = {series: ppeEnds.map(e => ({available: true, value: 100, period: {end: e}}))};   // PP&E / sales = 10%
    return L;
  };
  const oe = ownerEarnings(withPpe(1200, 50), cfg);
  // growth capex = 10% x (1200 - 1000) = 20; maintenance = 50 - 20 = 30; 100 + 30 - 30 = 100.
  assert.equal(oe.capex_split.growth_capex, 20);
  assert.equal(oe.capex_split.maintenance_capex, 30);
  assert.equal(oe.value, 100);
  assert.equal(oe.all_capex_value, 80);
  // Sales fell: no growth capex, all capex is upkeep.
  const fell = ownerEarnings(withPpe(900, 50), cfg);
  assert.equal(fell.capex_split.growth_capex, 0); assert.equal(fell.value, 80); assert.match(fell.capex_split.case, /did not rise/);
  // Growth estimate above all capex: upkeep is zero, never negative.
  const big = ownerEarnings(withPpe(1200, 10), cfg);
  assert.equal(big.capex_split.maintenance_capex, 0); assert.equal(big.value, 130); assert.match(big.capex_split.case, /upkeep is zero/);
  // PP&E filed for too few years: all capex, with the reason.
  const few = ownerEarnings(withPpe(1200, 50, ends.slice(-2)), cfg);
  assert.equal(few.value, 80); assert.equal(few.capex_split.available, false); assert.match(few.capex_split.reason, /2 of the last 5/);
});

test('value range: 10 years fading from company growth to the long-run rate, then the long-run rate forever', () => {
  const r = run();
  assert.equal(r.growth.value, 8);
  assert.equal(r.growth.long_run.value, 3.65);
  assert.equal(r.owner_earnings_yield.value, 11);
  assert.equal(r.owner_earnings_yield.vs_10y.value, 7);
  const v = r.value_range, rr = 0.09, g1 = 0.08, gT = 0.0365;
  let cash = 110, pv = 0;
  for (let t = 1; t <= 10; t++) { cash *= 1 + g1 + (gT - g1) * (t - 1) / 9; pv += cash / (1 + rr) ** t; }
  const final = cash * (1 + gT) / (rr - gT) / (1 + rr) ** 10;
  assert.equal(v.middle.discount_rate, 9);
  assert.equal(v.middle.first_10_years, Math.round(pv));
  assert.equal(v.middle.after_10_years, Math.round(final));
  assert.equal(v.middle.equity_value, Math.round(pv + final));
  assert.ok(v.low.per_share < v.middle.per_share && v.middle.per_share < v.high.per_share);
  assert.equal(v.margin_of_safety_price, Number((v.middle.per_share * 0.75).toFixed(2)));
  // A faster grower is worth more; the long-run rate is the same for everyone.
  assert.ok(run({cagr: 15}).value_range.middle.per_share > v.middle.per_share);
  // Starting growth is capped at 15%: 60% history values the same as 15%.
  const fast = run({cagr: 60});
  assert.equal(fast.growth.value, 15);
  assert.equal(fast.growth.company_value, 60);
  assert.equal(fast.growth.capped, true);
  assert.equal(r.growth.capped, false);
  assert.equal(fast.value_range.middle.per_share, run({cagr: 15}).value_range.middle.per_share);
  assert.match(buffettChecks({statements: {lines: lines()}, part1: part1(), macro, valuation: {market_cap: {available: true, value: 1000}}, price: {available: true, close: 10, date: 'd'}}, cfg).value_range.reason, /long-run/i);
});

test('verdict words follow the fixed rules', () => {
  const mid = run().value_range;
  assert.equal(run({price: 1}).verdict.word, 'quality at a discount');
  assert.equal(run({price: mid.high.per_share - 0.01}).verdict.word, 'quality, fairly priced');
  assert.equal(run({price: mid.high.per_share + 1}).verdict.word, 'quality, but expensive');
  assert.equal(run({price: 1, debt: 900}).verdict.word, 'at a discount, not durable');
  assert.equal(run({ni: -100}).verdict.word, 'cannot be valued');
  const noHist = buffettChecks({statements: {lines: lines()}, part1: {metrics: part1().metrics.slice(0, 3)}, macro, longRun,
    valuation: {market_cap: {available: true, value: 1000}}, price: {available: true, close: 10, date: 'd'}}, cfg);
  assert.equal(noHist.verdict.word, 'not enough history');
});

test('the model refuses a discount rate too close to growth', () => {
  const lowRates = structuredClone(macro);
  lowRates.snapshot.series[0].value = -1;
  const r = buffettChecks({statements: {lines: lines()}, part1: part1(), macro: lowRates, longRun,
    valuation: {market_cap: {available: true, value: 1000}}, price: {available: true, close: 10, date: 'd'}}, cfg);
  assert.match(r.value_range.reason, /breaks down/);
});

test('the long-run rate is CBO nominal GDP growth from the end of the 10-year stage to the last projected year, from the hash-checked file', async () => {
  const {loadLongRun, longRunRate} = await import('../lib/longrun.mjs');
  const root = new URL('..', import.meta.url).pathname;
  const lr = loadLongRun(root, cfg.long_run, 2026);
  assert.equal(lr.available, true);
  assert.deepEqual(lr.period, {start: '2036', end: '2056'});
  assert.ok(lr.value > 3 && lr.value < 4.5, String(lr.value));
  assert.equal(lr.source.publisher, 'CBO');
  assert.match(longRunRate([{date: '2030', variable: 'nominal_gdp_level', value: '100'}], {fromYear: 2040}).reason, /does not cover/);
  assert.throws(() => loadLongRun(root, {...cfg.long_run, sha256: '0'.repeat(64)}, 2026), /sha256/);
});
