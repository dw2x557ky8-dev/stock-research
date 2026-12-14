import test from 'node:test';
import assert from 'node:assert/strict';
import {trailingEps, buildSp500, historyRow, recordsFromStatements} from '../lib/sp500.mjs';
import {parseHoldings} from '../sources/ssga.mjs';
import {readFirstSheet, unzip} from '../lib/xlsx.mjs';
import {deflateRawSync} from 'node:zlib';

const Q = (start, end, val, accn = 'a') => ({start, end, val, accn});
// Calendar-year company: 10-Q quarters for Q1-Q3 and only the year for Q4.
const ni = [Q('2025-01-01', '2025-03-31', 10), Q('2025-04-01', '2025-06-30', 10), Q('2025-07-01', '2025-09-30', 10), {start: '2025-10-01', end: '2025-12-31', val: 18, derived: 'FY - (Q1 + Q2 + Q3)'},
  Q('2026-01-01', '2026-03-31', 12), Q('2026-04-01', '2026-06-30', 12), Q('2026-07-01', '2026-09-30', 12)];

test('records come from the statement build, derived quarters marked', () => {
  const S = {lines: {net_income: {series: [{available: true, period: {start: '2025-10-01', end: '2025-12-31', type: 'Q'}, value: 18, calculation: {formula: 'FY - (Q1 + Q2 + Q3)'}},
    {available: true, period: {start: '2025-01-01', end: '2025-12-31', type: 'FY'}, value: 48, source: {accession: 'k'}}]}}};
  assert.deepEqual(recordsFromStatements(S).ni, [{start: '2025-10-01', end: '2025-12-31', val: 18, derived: 'FY - (Q1 + Q2 + Q3)'}]);
});

test('trailing EPS uses the latest 4 quarters and the latest share count, else net income / EPS', () => {
  const e = trailingEps({ni, shares: [Q('2026-07-01', '2026-09-30', 6)]}, '2026-12-11');
  assert.equal(e.net_income_ttm, 18 + 36); assert.equal(e.value, 9); assert.equal(e.shares_implied, false);
  const i = trailingEps({ni, eps: [Q('2026-07-01', '2026-09-30', 2)]}, '2026-12-11');
  assert.equal(i.shares, 6); assert.equal(i.shares_implied, true);
  assert.match(trailingEps({ni, shares: []}, '2026-12-11').reason, /No diluted share count/);
  assert.match(trailingEps({ni: ni.slice(0, 4), shares: [Q('2025-07-01', '2025-09-30', 6)]}, '2026-12-11').reason, /more than 200 days/);
  assert.match(trailingEps({ni: ni.filter(x => x.end !== '2026-06-30')}, '2026-12-11').reason, /not back to back/);
});

test('index P/E is market value over earnings of what the fund holds; checks leave members out with reasons', () => {
  const mk = (n, price, epsQ, sharesOut, held) => ({ticker: `T${n}`, cik: String(n).padStart(10, '0'), price, held, frames: {ni: ['2026-01-01|2026-03-31', '2026-04-01|2026-06-30', '2026-07-01|2026-09-30', '2025-10-01|2025-12-31'].map(k => { const [s, e] = k.split('|'); return Q(s, e, epsQ * sharesOut); }), shares: [Q('2026-07-01', '2026-09-30', sharesOut)]}});
  const cos = [mk(1, 100, 1, 1000, 10), mk(2, 50, 0.5, 2000, 20), mk(3, 20, -0.1, 500, 5), mk(4, 10, 0.25, 4000, 40), mk(5, 30, 0.3, 10, 3)];
  // T5: fund holds 3 of 10 shares (0.3) while the rest hold 1% -> share check fails.
  const mv = cos.map(c => c.held * c.price), total = mv.reduce((a, b) => a + b, 0);
  const holdings = {as_of: '2026-12-10', holdings: cos.map((c, i) => ({ticker: c.ticker, name: c.ticker, weight: mv[i] / total * 100, shares_held: c.held}))};
  const tickers = Object.fromEntries(cos.map((c, i) => [i, {ticker: c.ticker, cik_str: Number(c.cik)}]));
  const s = buildSp500({holdings, tickers, companies: new Map(cos.map(c => [c.cik, c.frames])), quotes: new Map(cos.map(c => [c.ticker, {available: true, price: c.price, time: '2026-12-11T21:00:00.000Z'}])),
    profiles: new Map(), sectors: {sectors: []}, today: '2026-12-11'});
  assert.deepEqual(s.excluded.map(x => x.ticker), ['T5']);
  assert.match(s.excluded[0].reason, /share class|split/);
  // Included: T1..T4. MV = 1000+1000+100+400 = 2500; earnings = 10*4 + 20*2 + 5*(-0.4) + 40*1 = 118.
  assert.equal(s.index.value, Number((2500 / 118).toFixed(2)));
  assert.equal(s.index.coverage.losses, 1);
  assert.equal(s.price_date, '2026-12-11');
  assert.equal(historyRow(s).index, s.index.value);
  // A wrong price fails the price check.
  const bad = buildSp500({holdings, tickers, companies: new Map(cos.map(c => [c.cik, c.frames])), quotes: new Map(cos.map(c => [c.ticker, {available: true, price: c.ticker === 'T2' ? 100 : c.price, time: '2026-12-11T21:00:00.000Z'}])),
    profiles: new Map(), sectors: {sectors: []}, today: '2026-12-11'});
  assert.match(bad.excluded.find(x => x.ticker === 'T2').reason, /does not fit the SPY weight/);
});

test('reads the SPY holdings sheet out of an xlsx zip', () => {
  const cell = (r, c, v) => typeof v === 'number' ? `<c r="${c}${r}"><v>${v}</v></c>` : `<c r="${c}${r}" t="inlineStr"><is><t>${v}</t></is></c>`;
  const rows = [['Fund Name:', 'SPDR S&amp;P 500'], ['Ticker Symbol:', 'SPY'], ['Holdings:', 'As of 10-Dec-2026'], ['Name', 'Ticker', 'Identifier', 'SEDOL', 'Weight', 'Sector', 'Shares Held', 'Local Currency'],
    ...Array.from({length: 500}, (_, i) => [`CO ${i}`, i === 0 ? 'BRK.B' : `T${i}`, 'x', 'y', 0.2, '-', 100 + i, 'USD']), ['US DOLLAR', '-', 'z', '', 0.1, '-', 5, 'USD']];
  const sheet = `<worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(i + 1, 'ABCDEFGH'[j], v)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const zip = makeZip({'xl/worksheets/sheet1.xml': sheet});
  const h = parseHoldings(readFirstSheet(zip));
  assert.equal(h.as_of, '2026-12-10'); assert.equal(h.holdings.length, 500); assert.equal(h.holdings[0].ticker, 'BRK-B'); assert.equal(h.skipped.length, 1);
  assert.throws(() => parseHoldings(readFirstSheet(makeZip({'xl/worksheets/sheet1.xml': sheet.replace('As of', 'Was')}))), /As of/);
});

function makeZip(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text)), n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(local, n, data); central.push(c, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

test('members get their Fama-French group from the SIC code on file', async () => {
  const {loadSectorMap} = await import('../lib/sector-map.mjs');
  const sectors = loadSectorMap(new URL('..', import.meta.url).pathname);
  const ni = ['2026-01-01|2026-03-31', '2026-04-01|2026-06-30', '2026-07-01|2026-09-30', '2025-10-01|2025-12-31'].map(k => { const [s, e] = k.split('|'); return Q(s, e, 10); });
  const holdings = {as_of: '2026-12-10', holdings: [{ticker: 'AAA', name: 'A', weight: 50, shares_held: 1}, {ticker: 'BBB', name: 'B', weight: 50, shares_held: 1}]};
  const s = buildSp500({holdings, tickers: {0: {ticker: 'AAA', cik_str: 1}, 1: {ticker: 'BBB', cik_str: 2}},
    companies: new Map([['0000000001', {ni, shares: [Q('2026-07-01', '2026-09-30', 100)]}], ['0000000002', {ni, shares: [Q('2026-07-01', '2026-09-30', 100)]}]]),
    quotes: new Map([['AAA', {available: true, price: 10, time: '2026-12-11T21:00:00Z'}], ['BBB', {available: true, price: 10, time: '2026-12-11T21:00:00Z'}]]),
    profiles: new Map([['0000000001', {sic: 3571}], ['0000000002', {sic: 6022}]]), sectors, today: '2026-12-11'});
  assert.deepEqual(s.members.map(m => m.sector), ['buseq', 'money']);
  assert.equal(s.sectors.find(x => x.id === 'buseq').value, 25);   // price 10 / (40 / 100)
  assert.equal(s.sectors.find(x => x.id === 'utils').available, false);
});
