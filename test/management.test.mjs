import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {managementChecks, isSplitRatio} from '../lib/management.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config/mgmt.json', import.meta.url)));
// Fiscal years ending Dec 31, 2020 (the base) to 2025.
const Y = [2020, 2021, 2022, 2023, 2024, 2025];
const fy = (y, value, filed = `${y + 1}-02-15`, concept = 'x') => ({available: true, value, period: {start: `${y}-01-01`, end: `${y}-12-31`, type: 'FY'}, source: {concept, filed, accession: `acc-${y + 1}`}});
const line = (map, concept) => ({series: Object.entries(map).map(([y, v]) => fy(Number(y), v, undefined, concept))});
// Daily prices: `price(date)` before any split; a 2-for-1 split on 2023-07-03 halves the quoted close after it.
function rows(price = () => 100, {split = true} = {}) {
  const out = [];
  for (let t = Date.parse('2020-01-01'); t <= Date.parse('2026-06-30'); t += 864e5) {
    const date = new Date(t).toISOString().slice(0, 10), dow = new Date(t).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const after = split && date >= '2023-07-03';
    out.push({date, close: price(date) / (after ? 2 : 1), adj_close: price(date), split: split && date === '2023-07-03' ? 2 : 1, dividend: 0});
  }
  return {rows: out};
}
function statements(o = {}) {
  const ni = o.ni ?? {2021: 100, 2022: 100, 2023: 100, 2024: 100, 2025: 100};
  return {lines: {
    net_income: line({2020: 90, ...ni}),
    dividends_paid: line(o.div ?? {2021: 20, 2022: 20, 2023: 20, 2024: 20, 2025: 20}),
    buybacks: line(o.bb ?? {2021: 50, 2022: 50, 2023: 50, 2024: 50, 2025: 50}),
    // Filed before the split (2020-2022 counts in early 2023 10-Ks would be restated; here the 2020
    // count comes from a 10-K filed before the split, so it is on the old basis).
    diluted_shares: {series: [fy(2020, o.s0 ?? 10, '2021-02-15'), fy(2025, o.s1 ?? 20, '2026-02-15')]},
    shares_repurchased: line(o.sr ?? {2021: 0.5, 2022: 0.5, 2023: 0.5, 2024: 1, 2025: 1}, 'us-gaap:StockRepurchasedDuringPeriodShares'),
    ...(o.noValue ? {} : {buyback_value: line(o.bv ?? {2021: 50, 2022: 50, 2023: 50, 2024: 50, 2025: 50}, o.bvConcept ?? 'us-gaap:StockRepurchasedDuringPeriodValue')}),
    operating_cash_flow: line(o.ocf ?? {2021: 95, 2022: 95, 2023: 95, 2024: 95, 2025: 95}),
    acquisitions: line(o.acq ?? {2022: 1000}),
    impairment_goodwill: line(o.gw ?? {}), impairment_intangibles: line({}), investment_write_downs: line(o.inv ?? {}),
  }};
}
const roicYear = (y, nopat, ic) => ({available: true, value: nopat / ic * 100, period: {start: `${y}-01-01`, end: `${y}-12-31`, type: 'FY'},
  inputs: [{name: 'nopat', value: nopat}, {name: 'average_invested_capital', value: ic}]});
const part1 = (first = [100, 1000], last = [160, 1400]) => ({metrics: [{id: 'roic', annual: [roicYear(2021, ...first), roicYear(2022, 120, 1100), roicYear(2023, 130, 1200), roicYear(2024, 150, 1300), roicYear(2025, ...last)]}]});
const run = (o = {}, p = rows(), p1 = part1()) => managementChecks({statements: statements(o), part1: p1, prices: p}, cfg);

test('value from profit kept: market value change plus buybacks per dollar of profit kept, across a split', () => {
  // Start: 10 shares filed before the split = 20 today; close 100 = 50 today; value 1000. End: 20 shares at 50 = 1000.
  // Kept profit 5 x (100 - 20) = 400; buybacks 250. (1000 - 1000 + 250) / 400 = 0.625.
  const c = run().checks.value_kept;
  assert.equal(c.available, true); assert.equal(c.value, 0.63); assert.equal(c.pass, false);
  const up = run({}, rows(d => d >= '2025-06-01' ? 140 : 100)).checks.value_kept;   // end value 20 x 70 = 1400
  assert.equal(up.value, 1.63); assert.equal(up.pass, true);
  assert.match(run({div: {2021: 100, 2022: 100, 2023: 100, 2024: 100, 2025: 100}}).checks.value_kept.reason, /not positive/);
  assert.match(run({}, {rows: []}).checks.value_kept.reason, /No price history/);
});

test('return on new capital: extra after-tax operating income over extra invested capital', () => {
  const c = run().checks.new_capital;
  assert.equal(c.value, 15); assert.equal(c.pass, true);      // 60 / 400
  assert.equal(run({}, rows(), part1([100, 1000], [120, 1400])).checks.new_capital.pass, false);   // 20 / 400 = 5%
  const shrink = run({}, rows(), part1([100, 1000], [160, 900])).checks.new_capital;
  assert.equal(shrink.pass, true); assert.match(shrink.note, /up \$60 while invested capital fell \$100/);
  const both = run({}, rows(), part1([100, 1000], [90, 900])).checks.new_capital;
  assert.equal(both.pass, false); assert.equal(both.failure, 'Less income on less capital'); assert.match(both.note, /down \$10 while invested capital fell \$100/);
});

test('share count: compound yearly change on today\'s basis', () => {
  assert.equal(run().checks.dilution.value, 0); assert.equal(run().checks.dilution.pass, true);   // 20 (10 x 2) to 20
  const d = run({s1: 24}).checks.dilution;
  assert.equal(d.value, 3.71); assert.equal(d.pass, false); assert.equal(d.failure, 'Owners diluted');
});

test('buyback prices: price paid against the year\'s average close, split-adjusted', () => {
  // The average close is 50 on today's basis every year. 2021 and 2022 counts were filed before the
  // split, so 0.5 shares are 1 today: 50 paid. 2023's 10-K came after it: 0.5 shares at 100 fails.
  const b = run().checks.buybacks;
  assert.equal(b.available, true);
  assert.deepEqual(b.inputs.map(i => i.price_paid), [50, 50, 100, 50, 50]);
  assert.equal(b.value, 4); assert.equal(b.pass, true);
  const none = run({bb: {}}).checks.buybacks;
  assert.equal(none.available, false); assert.equal(none.skipped, true);
  // Two of five years without a share count, two at good prices: cannot reach or rule out 3.
  const gap = run({sr: {2021: 0.5, 2022: 0.5, 2023: 0.5}}).checks.buybacks;
  assert.equal(gap.available, false); assert.match(gap.reason, /too few to decide/);
  // Only two buyback years: both must be at or below the average.
  assert.equal(run({bb: {2021: 50, 2022: 50}}).checks.buybacks.pass, true);
  // Dollars and shares must be one filed pair; the cash flow line is never the price.
  assert.match(run({bvConcept: 'us-gaap:StockRepurchasedAndRetiredDuringPeriodValue'}).checks.buybacks.note, /not one filed pair/);
  assert.match(run({noValue: true}).checks.buybacks.reason, /too few to decide/);
  assert.match(run({noValue: true}).checks.buybacks.note, /no tag for the dollar amount/);
});

test('only whole-number ratios count as stock splits, not spin-off adjustments', () => {
  for (const f of [2, 4, 7.000007, 20, 1.5, 4 / 3, 0.1, 50]) assert.equal(isSplitRatio(f), true, String(f));
  for (const f of [1.197, 1.01, 1.033, 1.017]) assert.equal(isSplitRatio(f), false, String(f));
  const r = rows(); r.rows.find(x => x.date === '2024-10-01').split = 1.197;
  const m = run({}, r);
  assert.deepEqual(m.ignored_adjustments, [{date: '2024-10-01', factor: 1.197}]);
  assert.equal(m.checks.dilution.value, 0);
});

test('write-offs against acquisitions, and earnings backed by cash', () => {
  assert.equal(run().checks.write_offs.pass, true); assert.equal(run().checks.write_offs.value, 0);
  const w = run({gw: {2024: 80}, inv: {2025: 40}}).checks.write_offs;
  assert.equal(w.value, 12); assert.equal(w.pass, false);
  const noAcq = run({acq: {}, inv: {2023: 5}}).checks.write_offs;
  assert.equal(noAcq.available, false); assert.match(noAcq.reason, /no cash was spent buying businesses/);
  const cash = run().checks.cash_backing;
  assert.equal(cash.value, 0.95); assert.equal(cash.pass, true);
  assert.equal(run({ocf: {2021: 50, 2022: 50, 2023: 50, 2024: 50, 2025: 50}}).checks.cash_backing.pass, false);
});

test('too few fiscal years: every check says why; summary counts', () => {
  const short = run({ni: {2024: 100, 2025: 100}});
  assert.equal(short.summary, 'not determined');
  assert.ok(Object.values(short.checks).every(c => !c.available && /fiscal years of net income/.test(c.reason)));
  assert.equal(run().summary, '5 of 6 pass, 1 fail');
  assert.equal(run().shown_only, true);
});
