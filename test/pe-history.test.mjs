import test from 'node:test';
import assert from 'node:assert/strict';
import {peHistory, knownAt, percentile, shownPe} from '../lib/pe-history.mjs';

// 6 years of weekday prices with a 2:1 split on 2024-01-02; quarters filed 30 days after they end.
const days = []; for (let d = Date.parse('2020-01-01'); d <= Date.parse('2025-12-31'); d += 864e5) { const t = new Date(d); if (t.getUTCDay() % 6) days.push(t.toISOString().slice(0, 10)); }
const SPLIT = '2024-01-02';
const rows = days.map(date => ({date, close: date >= SPLIT ? 50 : 100, adj_close: 1, split: date === SPLIT ? 2 : 1}));
const QE = ['03-31', '06-30', '09-30', '12-31'], QS = ['01-01', '04-01', '07-01', '10-01'];
const plus30 = d => new Date(Date.parse(d) + 30 * 864e5).toISOString().slice(0, 10);
const ni = [], sh = [];
for (let y = 2019; y <= 2025; y++) for (let q = 0; q < 4; q++) {
  const period = {start: `${y}-${QS[q]}`, end: `${y}-${QE[q]}`, type: 'Q'};
  const filed = plus30(period.end);
  ni.push({available: true, value: y === 2022 ? -100 : 25, unit: 'USD', period, source: {publisher: 'SEC', filed: y === 2021 && q === 0 ? '2022-04-30' : filed, ...(y === 2021 && q === 0 ? {first_filed: filed} : {})}});
  // Shares are reported pre-split (100) in filings before the split and post-split (200) after it.
  sh.push({available: true, value: filed >= SPLIT ? 200 : 100, unit: 'shares', period, source: {publisher: 'SEC', filed}});
}
const statements = {cik: '0000000001', lines: {net_income: {series: ni}, diluted_shares: {series: sh}}};
const h = peHistory(statements, {rows}, {ticker: 'X'});

test('P/E puts price and shares on today\'s split basis', () => {
  assert.equal(h.available, true, h.reason);
  // Before the split: price 100 -> 50 today-basis; shares 100 -> 200. EPS = 100 / 200 = 0.5, P/E 100.
  // After: price 50, shares 200, EPS 0.5, P/E 100. The same company at the same price: no jump.
  assert.ok(h.chart.every(([, pe]) => pe === 100), JSON.stringify(h.chart.slice(0, 3)));
  assert.equal(h.current.value, 100);
  assert.equal(h.median.value, 100);
  assert.deepEqual(h.splits, [{date: SPLIT, factor: 2}]);
});

test('loss years leave days out, counted; only what was filed by each day is used', () => {
  assert.ok(h.days_without.loss > 200, 'trailing losses through 2022 filings');
  assert.match(h.note, /days with zero or negative trailing earnings/);
  assert.ok(h.chart.every(([d]) => d < '2022-04-30' || d >= '2024-01-30'), 'no P/E while trailing earnings include a 2022 loss quarter');
});

test('first filing date counts as when a figure was known', () => {
  assert.equal(knownAt(ni.find(f => f.period.end === '2021-03-31')), '2021-04-30');
  assert.equal(knownAt({inputs: [{filed: '2021-02-01'}, {filed: '2021-05-01', first_filed: '2021-03-01'}]}), '2021-03-01');
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
});

test('not enough history is unavailable with the reason', () => {
  const short = peHistory(statements, {rows: rows.slice(-100)}, {ticker: 'X'});
  assert.equal(short.available, false);
  assert.match(short.reason, /Only \d+ trading days/);
  assert.match(peHistory({cik: '1', lines: {net_income: {series: ni}, diluted_shares: {series: []}}}, {rows}, {ticker: 'X'}).reason, /No share count or diluted EPS/);
  const eps = ni.map(f => ({...f, value: f.value / 100, unit: 'USD/shares'}));
  const implied = peHistory({cik: '1', lines: {net_income: {series: ni}, diluted_shares: {series: []}, eps_diluted: {series: eps}}}, {rows}, {ticker: 'X'});
  assert.equal(implied.available, true, 'shares implied by net income / EPS');
  assert.match(implied.current.inputs.at(-1).name, /implied/);
});

test('no P/E today when today\'s trailing earnings are not positive', () => {
  const loss = ni.map(f => f.period.end >= '2025-01-01' ? {...f, value: -100} : f);
  const x = peHistory({...statements, lines: {...statements.lines, net_income: {series: loss}}}, {rows}, {ticker: 'X'});
  assert.equal(x.available, true);
  assert.equal(x.current.available, false);
  assert.match(x.current.reason, /a loss/);
  assert.equal(x.current.loss, true);
});

test('a share count restated after a split keeps the restated filing as its split basis', () => {
  // Every quarter's share count comes from a filing after the split (restated to 200) but was first
  // public before it: counting the split again would double the shares and the P/E.
  const restated = sh.map(f => ({...f, value: 200, source: {...f.source, filed: f.source.filed >= SPLIT ? f.source.filed : '2024-05-01', first_filed: f.source.filed}}));
  const x = peHistory({...statements, lines: {...statements.lines, diluted_shares: {series: restated}}}, {rows}, {ticker: 'X'});
  assert.ok(x.chart.every(([, pe]) => pe === 100), JSON.stringify(x.chart.slice(0, 3)));
});

test('one P/E for every page: its own history when available, else the VAL-1 ratio', () => {
  const val1 = {available: true, value: 37.2}, val2 = {available: true, value: 37.7}, loss = {available: false, loss: true, reason: 'loss'};
  assert.equal(shownPe({valuation: {pe_ttm: val1}, part3: {own_pe: {available: true, current: val2}}}), val2);
  assert.equal(shownPe({valuation: {pe_ttm: val1}, part3: {own_pe: {available: true, current: loss}}}), loss);
  assert.equal(shownPe({valuation: {pe_ttm: val1}, part3: {own_pe: {available: false, reason: 'x'}}}), val1);
  assert.equal(shownPe({valuation: {pe_ttm: val1}}), val1);
});
