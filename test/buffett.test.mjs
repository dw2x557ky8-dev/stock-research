import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {durability} from '../lib/buffett.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config/val5.json', import.meta.url)));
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
