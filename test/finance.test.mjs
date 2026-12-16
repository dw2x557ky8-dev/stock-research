import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {isFinance, financePanel} from '../lib/finance.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config/fin.json', import.meta.url)));
const shareClasses = JSON.parse(fs.readFileSync(new URL('../config/share-classes.json', import.meta.url)));
const fy = (start, end, value) => ({available: true, value, period: {type: 'FY', start, end}});
const inst = (end, value) => ({available: true, value, period: {type: 'I', end}});
const years = [2020, 2021, 2022, 2023, 2024, 2025];
const eq = [1000, 1100, 1200, 1300, 1400, 1500];

function lines({shares = true, eps = false} = {}) {
  const ni = years.slice(1).map((y, i) => fy(`${y}-01-01`, `${y}-12-31`, 115 + i * 10));
  return {
    equity: {series: years.map((y, i) => inst(`${y}-12-31`, eq[i])), latest: inst('2026-09-30', 1600)},
    net_income: {series: ni, ttm: {available: true, value: 160, period: {end: '2026-09-30'}}},
    diluted_shares: {series: shares ? years.slice(1).map(y => fy(`${y}-01-01`, `${y}-12-31`, 100)) : []},
    eps_diluted: {series: eps ? ni.map(f => ({...f, value: f.value / 0.1})) : []},
  };
}
const valuation = {market_cap: {available: true, value: 3200, inputs: [{name: 'price', value: 32}, {name: 'shares', value: 100}]}, pb: {available: true, value: 2, unit: 'ratio'}};

test('only the Money group is a finance company', () => {
  assert.equal(isFinance({id: 'money'}, cfg), true);
  assert.equal(isFinance({id: 'hitec'}, cfg), false);
  assert.equal(isFinance({id: 'money'}, undefined), false);
});

test('return on equity uses average equity; book value per share and its growth', () => {
  const p = financePanel({statements: {cik: '1', lines: lines()}, valuation, ticker: 'X', shareClasses}, cfg);
  assert.equal(p.covered, false);
  // FY2021: 115 / avg(1000, 1100) = 10.95%.
  assert.equal(p.roe_average.series[0].value, 10.95);
  assert.equal(p.roe_average.years, 5);
  assert.equal(p.roe_ttm.value, 10);   // 160 / 1600
  assert.equal(p.book_value_per_share.value, 16);   // 1600 / 100 shares
  // 11.00 (FY2021) to 15.00 (FY2025) over 4 years.
  assert.equal(p.book_value_growth.value, r2(((15 / 11) ** (1 / 4) - 1) * 100));
  assert.equal(p.price_to_book.value, 2);   // 3200 / 1600, no preferred stock filed
});

test('Berkshire: shares implied from EPS and converted to BRK-B units', () => {
  const p = financePanel({statements: {cik: '0001067983', lines: lines({shares: false, eps: true})}, valuation, ticker: 'BRK-B', shareClasses}, cfg);
  // Implied 0.1 Class A shares a year x 1,500 = 150 BRK-B units; FY2025 equity 1500 -> $10.
  assert.equal(p.book_value_growth.series.at(-1).value, 10);
  assert.match(p.book_value_growth.series.at(-1).calculation.formula, /1500 BRK-B per reported share/);
});

test('missing equity makes the figure unavailable with a reason', () => {
  const L = lines(); L.equity = {series: [], latest: {available: false, reason: 'not filed'}};
  const p = financePanel({statements: {cik: '1', lines: L}, valuation, ticker: 'X', shareClasses}, cfg);
  assert.equal(p.roe_average.available, false);
  assert.equal(p.book_value_per_share.available, false);
  assert.equal(p.book_value_growth.available, false);
});

test('preferred stock comes out of equity; filed but missing at a date is unavailable', () => {
  const L = lines(); L.preferred_stock = {series: years.map(y => inst(`${y}-12-31`, 100))};
  L.equity.latest = inst('2025-12-31', 1500);
  const p = financePanel({statements: {cik: '1', lines: L}, valuation, ticker: 'X', shareClasses}, cfg);
  assert.equal(p.book_value_per_share.value, 14);   // (1500 - 100) / 100
  assert.equal(p.roe_average.series[0].value, r2(115 / 950 * 100));
  assert.equal(p.price_to_book.value, Number((3200 / 1400).toFixed(4)));
  L.preferred_stock.series = L.preferred_stock.series.slice(0, 3);
  const q = financePanel({statements: {cik: '1', lines: L}, valuation, ticker: 'X', shareClasses}, cfg);
  assert.equal(q.roe_average.series.at(-1).available, false);
  assert.match(q.roe_average.series.at(-1).reason, /Preferred stock not filed/);
});

const r2 = v => Number(v.toFixed(2));
