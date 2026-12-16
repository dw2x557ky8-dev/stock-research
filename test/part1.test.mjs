import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildPart1, trendCall, quarterGrid, changeFact} from '../lib/part1.mjs';
import {analystRatio} from '../lib/analyst.mjs';

const config = JSON.parse(fs.readFileSync(new URL('../config/part1.json', import.meta.url)));
const rule = config.trend_rule;

// 24 calendar quarters, 2020 Q1 to 2025 Q4, with fiscal years; values grow steadily.
const QE = ['03-31', '06-30', '09-30', '12-31'], QS = ['01-01', '04-01', '07-01', '10-01'];
const quarters = [];
for (let y = 2020; y <= 2025; y++) for (let q = 0; q < 4; q++) quarters.push({start: `${y}-${QS[q]}`, end: `${y}-${QE[q]}`, i: quarters.length});
const src = (concept, end) => ({publisher: 'SEC', kind: 'xbrl', concept, form: end.endsWith('12-31') ? '10-K' : '10-Q', accession: `0000000001-${end}`, filed: end});
function dur(line, fn, {skipQ4 = false} = {}) {
  const series = [];
  for (const q of quarters) if (!(skipQ4 && q.end.endsWith('12-31'))) series.push({available: true, value: fn(q.i), unit: line === 'eps_diluted' ? 'USD/shares' : 'USD', period: {start: q.start, end: q.end, type: 'Q'}, source: src(line, q.end)});
  for (let y = 2020; y <= 2025; y++) { const qs = quarters.filter(q => q.start.startsWith(String(y)));
    series.push({available: true, value: qs.reduce((a, q) => a + fn(q.i), 0), unit: 'USD', period: {start: `${y}-01-01`, end: `${y}-12-31`, type: 'FY'}, source: src(line, `${y}-12-31`)}); }
  return {kind: 'duration', series: series.sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type))};
}
const inst = (line, fn) => ({kind: 'instant', series: [{end: '2019-12-31', i: -1}, ...quarters].map(q => ({available: true, value: fn(q.i), unit: 'USD', period: {end: q.end, type: 'I'}, source: src(line, q.end)}))});
const empty = {kind: 'duration', series: []};
const lines = {
  revenue: dur('revenue', i => 1000 * 1.03 ** i),
  gross_profit: dur('gross_profit', i => 1000 * 1.03 ** i * (0.40 + i * 0.002)),
  operating_income: dur('operating_income', i => 1000 * 1.03 ** i * 0.2),
  net_income: dur('net_income', i => 1000 * 1.03 ** i * 0.15),
  pretax_income: dur('pretax_income', i => 1000 * 1.03 ** i * 0.19),
  income_tax: dur('income_tax', i => 1000 * 1.03 ** i * 0.04),
  eps_diluted: dur('eps_diluted', i => 1 + i * 0.05, {skipQ4: true}),
  operating_cash_flow: dur('operating_cash_flow', i => 250 + i * 5),
  capex: dur('capex', () => 50),
  interest_expense: dur('interest_expense', () => 10),
  diluted_shares: dur('diluted_shares', i => 100 - i * 0.5, {skipQ4: true}),
  dividends_paid: dur('dividends_paid', () => 20), buybacks: empty,
  cash: inst('cash', () => 500), equity: inst('equity', i => 2000 + i * 50),
  debt_current: inst('debt_current', () => 100), commercial_paper: {kind: 'instant', series: []}, debt_noncurrent: inst('debt_noncurrent', () => 900), debt_total: {kind: 'instant', series: []},
};
const p = buildPart1({lines}, config);
const m = id => p.metrics.find(x => x.id === id);

test('the grid is the last 20 quarters', () => {
  assert.equal(p.quarters.length, 20);
  assert.equal(p.quarters[0].end, '2021-03-31');
  assert.equal(p.quarters.at(-1).end, '2025-12-31');
  assert.equal(quarterGrid(lines, 4).length, 4);
});

test('quarter values cite their inputs; Q4 per-share gaps say why', () => {
  const om = m('operating_margin').latest;
  assert.equal(om.value, 20);
  assert.deepEqual(om.inputs.map(i => i.name), ['operating_income', 'revenue']);
  assert.equal(om.inputs[0].source.concept, 'operating_income');
  const eps = m('eps_diluted');
  assert.equal(eps.series.at(-1).available, false);
  assert.match(eps.series.at(-1).reason, /10-K reports only the full year/);
  assert.equal(eps.latest.period.end, '2025-09-30', 'falls back to the newest quarter with a value');
  assert.equal(eps.change.inputs[1].period.end, '2024-09-30');
  assert.equal(eps.trend.available, true, 'three matched quarters are enough');
  assert.match(m('buybacks').latest.reason, /not reported in this company's filings/);
  assert.equal(m('debt').latest.value, 1000);
  assert.equal(m('debt_to_equity').latest.value, Number((1000 / (2000 + 23 * 50)).toFixed(4)));
});

test('cash-flow metrics show the trailing four quarters, compared with a year earlier', () => {
  const fcf = m('free_cash_flow');
  assert.equal(fcf.latest.period.type, 'TTM');
  assert.equal(fcf.latest.value, [20, 21, 22, 23].reduce((a, i) => a + 250 + i * 5 - 50, 0));
  const prior = [16, 17, 18, 19].reduce((a, i) => a + 250 + i * 5 - 50, 0);
  assert.equal(fcf.change.value, Number(((fcf.latest.value / prior - 1) * 100).toFixed(2)));
  assert.equal(m('interest_coverage').latest.value, Number(([20, 21, 22, 23].reduce((a, i) => a + 200 * 1.03 ** i, 0) / 40).toFixed(4)));
});

test('TR-2 calls rising, flat, and flat when the slope disagrees', () => {
  assert.equal(m('revenue').trend.label, 'Rising');
  assert.equal(m('revenue').trend.tone, 'good');
  assert.equal(m('gross_margin').trend.label, 'Flat', '0.8 pts a year is within 1 pt');
  assert.equal(m('capex').trend.label, 'Flat');
  assert.equal(m('cash').trend.label, 'Flat');
  const q = (v, i) => ({available: true, value: v, unit: 'USD', period: {start: `x${i}`, end: `q${i}`}});
  // Falls for 12 quarters then jumps 10% in the last year: the 1-year change is up, the 20-quarter slope is down.
  const series = [...Array(12)].map((_, i) => q(200 - i * 8, i)).concat([...Array(4)].map((_, i) => q(100, 12 + i)), [...Array(4)].map((_, i) => q(110, 16 + i)));
  const t = trendCall(series, rule, {unit: 'USD', better: 'up'});
  assert.equal(t.label, 'Flat');
  assert.match(t.explain, /disagrees/);
  assert.equal(trendCall(series.slice(-7), rule, {unit: 'USD'}).available, false);
  const gappy = series.map((f, i) => i % 4 === 3 ? {available: false, reason: 'Q4'} : f);
  assert.equal(trendCall(gappy, rule, {unit: 'USD'}).explain.includes('3 matched'), true);
  // TR-2: from a loss, the change is measured against the size of the loss.
  const fromLoss = trendCall([...Array(8)].map((_, i) => q(i < 4 ? -10 : -5 + i, i)), rule, {unit: 'USD', better: 'up'});
  assert.equal(fromLoss.label, 'Rising'); assert.equal(fromLoss.tone, 'good'); assert.equal(fromLoss.value, 105);
  const deeper = trendCall([...Array(8)].map((_, i) => q(-10 - i * 2, i)), rule, {unit: 'USD', better: 'up'});
  assert.equal(deeper.label, 'Falling'); assert.equal(deeper.tone, 'bad');
  assert.match(trendCall([...Array(8)].map((_, i) => q(i < 4 ? 0 : 5, i)), rule, {unit: 'USD'}).reason, /zero/);
  const debt = trendCall([...Array(8)].map((_, i) => q(100 + i * 10, i)), rule, {unit: 'USD', better: 'down'});
  assert.equal(debt.label, 'Rising'); assert.equal(debt.tone, 'bad');
});

test('5-year growth, share-count change and returns on capital', () => {
  const g = m('revenue').cagr5;
  assert.equal(g.period.start, '2020-12-31');
  assert.ok(Math.abs(g.value - (1.03 ** 4 - 1) * 100) < 0.05);
  assert.equal(m('diluted_shares').change5.available, true);
  const roe = m('roe');
  assert.equal(roe.annual.length, 5);
  const ni25 = [20, 21, 22, 23].reduce((a, i) => a + 150 * 1.03 ** i, 0);
  assert.equal(roe.latest.value, Number((ni25 / ((2000 + 19 * 50 + 2000 + 23 * 50) / 2) * 100).toFixed(2)));
  const roic = m('roic');
  assert.equal(roic.latest.available, true);
  assert.equal(roic.average.available, true);
  assert.ok(roic.average.min <= roic.average.value && roic.average.value <= roic.average.max);
  assert.match(roic.latest.inputs[0].source.derived.formula, /income_tax \/ pretax_income/);
});

test('P1-4: invested capital includes operating lease liabilities', () => {
  const roicOf = extra => buildPart1({lines: {...lines, ...extra}}, config).metrics.find(x => x.id === 'roic').latest;
  const ic = e => 100 + 900 + 2000 + e * 50 - 500;
  const none = roicOf({});
  assert.equal(none.inputs[1].value, (ic(19) + ic(23)) / 2, 'never filed: leases count as 0');
  assert.match(none.inputs[1].source.derived.formula, /operating leases/);
  // Total filed: used directly. Parts only: summed. Both raise invested capital by 300 at each year end.
  const total = roicOf({lease_total: inst('lease_total', () => 300)});
  const parts = roicOf({lease_current: inst('lease_current', () => 100), lease_noncurrent: inst('lease_noncurrent', () => 200)});
  for (const r of [total, parts]) {
    assert.equal(r.inputs[1].value, (ic(19) + ic(23)) / 2 + 300);
    assert.ok(r.value < none.value);
  }
  // Filed in some periods but not at a year end: unavailable, not guessed.
  const gap = inst('lease_total', () => 300); gap.series = gap.series.filter(f => f.period.end !== '2024-12-31');
  const r = roicOf({lease_total: gap});
  assert.equal(r.available, false);
  assert.match(r.reason, /invested capital/);
});

test('P1-5: operating income and pretax income rebuilt for ROIC when not filed', () => {
  const noFY = l => ({...l, series: l.series.filter(f => f.period.type !== 'FY')});
  const roicOf = extra => buildPart1({lines: {...lines, ...extra}}, config).metrics.find(x => x.id === 'roic').latest;
  const filed = roicOf({});
  const pre = 1000 * [20, 21, 22, 23].reduce((a, i) => a + 1.03 ** i, 0) * 0.19, oiFiled = 1000 * [20, 21, 22, 23].reduce((a, i) => a + 1.03 ** i, 0) * 0.2;
  const nopatOf = r => r.inputs[0].value;
  // No operating income: pretax - net interest income, else pretax + interest expense (40 a year), else pretax.
  const withNet = roicOf({operating_income: noFY(lines.operating_income), interest_net: dur('interest_net', () => -5)});
  assert.ok(Math.abs(nopatOf(withNet) / (1 - 0.04 / 0.19) - (pre + 20)) < 1e-6);
  const withGross = roicOf({operating_income: noFY(lines.operating_income)});
  assert.ok(Math.abs(nopatOf(withGross) / (1 - 0.04 / 0.19) - (pre + 40)) < 1e-6);
  const bare = roicOf({operating_income: noFY(lines.operating_income), interest_expense: noFY(lines.interest_expense)});
  assert.ok(Math.abs(nopatOf(bare) / (1 - 0.04 / 0.19) - pre) < 1e-6);
  assert.ok(Math.abs(nopatOf(filed) / (1 - 0.04 / 0.19) - oiFiled) < 1e-6, 'filed operating income is used when present');
  // No pretax income: net income + income tax.
  const noPre = roicOf({pretax_income: noFY(lines.pretax_income)});
  const ni = 150 * [20, 21, 22, 23].reduce((a, i) => a + 1.03 ** i, 0), tax = 40 * [20, 21, 22, 23].reduce((a, i) => a + 1.03 ** i, 0);
  assert.ok(Math.abs(nopatOf(noPre) - oiFiled * (1 - tax / (ni + tax))) < 1e-6);
});

const rec = rows => ({available: true, rows, artifact: {url: 'https://finnhub.io/api/v1/stock/recommendation?symbol=X', sha256: 'abc', retrieved_at: '2026-12-14T00:00:00Z'}});
test('analyst ratio: latest month before the cutoff, strictly checked', () => {
  const a = analystRatio(rec([{period: '2026-12-01', strongBuy: 10, buy: 20, hold: 15, sell: 3, strongSell: 2, symbol: 'X'}, {period: '2026-11-01', strongBuy: 9, buy: 20, hold: 16, sell: 3, strongSell: 2}]), {ticker: 'X', cutoff: '2026-12-14T00:00:00Z'});
  assert.equal(a.value, 60);
  assert.deepEqual([a.buy, a.hold, a.sell, a.total], [30, 15, 5, 50]);
  assert.equal(a.source.month, '2026-12-01');
  assert.equal(a.history.length, 2);
  assert.ok(!a.source.url.includes('token'));
  assert.match(analystRatio(rec([{period: '2026-12-01', strongBuy: -1, buy: 2, hold: 1, sell: 0, strongSell: 0}]), {cutoff: '2026-12-14T00:00:00Z'}).reason, /failed the checks/);
  assert.match(analystRatio(rec([{period: '2026-06-01', strongBuy: 1, buy: 2, hold: 1, sell: 0, strongSell: 0}]), {cutoff: '2026-12-14T00:00:00Z'}).reason, /days old/);
  assert.match(analystRatio(rec([]), {ticker: 'X'}).reason, /no analyst/);
  assert.match(analystRatio({available: false, reason: 'No Finnhub API key configured (FINNHUB_API_KEY)'}).reason, /FINNHUB_API_KEY/);
});

test('P1-2: each quarterly metric carries every filed fiscal year, built the same way', () => {
  const rev = p.metrics.find(m => m.id === 'revenue'), gm = p.metrics.find(m => m.id === 'gross_margin');
  assert.equal(rev.fiscal_years.length, 6);
  assert.equal(rev.fiscal_years[5].period.end, '2025-12-31');
  assert.equal(rev.fiscal_years[5].value, lines.revenue.series.find(f => f.period.type === 'FY' && f.period.end === '2025-12-31').value);
  const g = gm.fiscal_years[5], fy = k => lines[k].series.find(f => f.period.type === 'FY' && f.period.end === '2025-12-31').value;
  assert.equal(g.value, Number((fy('gross_profit') / fy('revenue') * 100).toFixed(2)));
  assert.equal(g.inputs.length, 2);
  assert.equal(p.metrics.find(m => m.id === 'roic').fiscal_years, undefined);
});

test('P1-3: a loss year still gets a year-ago change in dollars and a return on capital', () => {
  const q = (v, end) => ({available: true, value: v, unit: 'USD', period: {end}});
  const c = changeFact(q(-50, '2026-09-30'), q(-200, '2025-09-30'), 'free_cash_flow');
  assert.equal(c.available, true); assert.equal(c.value, 150); assert.equal(c.unit, 'USD'); assert.equal(c.absolute, true);
  assert.equal(changeFact(q(120, '2026-09-30'), q(100, '2025-09-30'), 'x').unit, 'percent');
});

test('P1-3: in a loss year return on invested capital uses operating income, untaxed', () => {
  const lossLines = {...lines, operating_income: dur('operating_income', i => -50), pretax_income: dur('pretax_income', i => -60)};
  const roic = buildPart1({lines: lossLines}, config).metrics.find(x => x.id === 'roic');
  assert.equal(roic.latest.available, true);
  assert.ok(roic.latest.value < 0);
  assert.match(roic.latest.inputs[0].source.derived.formula, /tax rate is taken as 0/);
});
