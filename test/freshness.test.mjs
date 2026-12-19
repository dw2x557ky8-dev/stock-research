import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildStatements} from '../lib/statements.mjs';
import {annualOnly} from '../lib/freshness.mjs';

const fm = JSON.parse(fs.readFileSync(new URL('../config/concepts.json', import.meta.url)));
let n = 0;
const r = (start, end, val, form, filed) => ({...(start ? {start} : {}), end, val, accn: `0000000004-26-${String(++n).padStart(6, '0')}`, fy: null, fp: null, form, filed});
// Revenue is filed every quarter. D&A moves to a tag the map does not read (both tags in the 10-Ks).
const quarters = [['2025-01-01', '2025-03-31', '2025-04-25'], ['2025-04-01', '2025-06-30', '2025-07-25'], ['2025-07-01', '2025-09-30', '2025-10-25'],
  ['2025-10-01', '2025-12-31', '2026-01-30'], ['2026-01-01', '2026-03-31', '2026-04-25'], ['2026-04-01', '2026-06-30', '2026-07-25'], ['2026-07-01', '2026-09-30', '2026-10-25']];
const company = (newTag = 'NewDandA') => ({cik: 4, entityName: 'Switcher', facts: {'us-gaap': {
  Revenues: {units: {USD: quarters.map(([s, e, f]) => r(s, e, 1000, '10-Q', f))}},
  DepreciationAndAmortization: {units: {USD: [r('2024-01-01', '2024-12-31', 400, '10-K', '2025-02-01'), r('2025-01-01', '2025-12-31', 420, '10-K', '2026-02-01')]}},
  [newTag]: {units: {USD: [r('2024-01-01', '2024-12-31', 400, '10-K', '2026-02-01'), r('2025-01-01', '2025-12-31', 420, '10-K', '2026-02-01'),
    r('2026-01-01', '2026-09-30', 330, '10-Q', '2026-10-25')]}},
  ShortTermInvestments: {units: {USD: [r(null, '2025-03-31', 50, '10-Q', '2025-04-25'), r(null, '2025-06-30', 60, '10-Q', '2025-07-25')]}}}}});

test('a figure that stops while filings go on is flagged, with the tag that carries it now', () => {
  const s = buildStatements(company(), fm, {cutoff: '2026-12-15T00:00:00Z'});
  const da = s.checks.find(k => k.id === 'fresh:depreciation');
  assert.equal(da.ok, false);
  assert.deepEqual(da.candidates.map(c => c.concept), ['us-gaap:NewDandA']);
  assert.match(s.lines.depreciation.ttm.reason, /filed reports through 2026-09-30, but this figure stops at 2025-12-31: .*us-gaap:NewDandA \(through 2026-09-30\)/);
  // Quarterly, then nothing, and no other tag repeats it: possibly no longer reported.
  const si = s.checks.find(k => k.id === 'fresh:short_investments');
  assert.deepEqual(si.candidates, []);
  assert.match(si.warning, /possibly no longer reported/);
  assert.ok(!s.checks.some(k => k.id === 'fresh:revenue'), 'a current line is not flagged');
});

test('a single matching value is a coincidence, not a candidate; annual-only figures are not flagged', () => {
  const c = company();
  c.facts['us-gaap'].NewDandA.units.USD.shift();   // now only FY2025 matches
  const s = buildStatements(c, fm, {cutoff: '2026-12-15T00:00:00Z'});
  assert.ok(!s.checks.some(k => k.id === 'fresh:depreciation'), 'filed once a year with no other tag: normal');
  assert.equal(annualOnly([{available: true, period: {end: '2024-12-31'}}, {available: true, period: {end: '2025-12-31'}}]), true);
  assert.equal(annualOnly([{available: true, period: {end: '2025-09-30'}}, {available: true, period: {end: '2025-12-31'}}]), false);
});

test('a tag the map already reads for another line is never a candidate', () => {
  const s = buildStatements(company('CapitalExpendituresIncurredButNotYetPaid'), {...fm, lines: {...fm.lines, capex: {...fm.lines.capex, concepts: [...fm.lines.capex.concepts, 'us-gaap:CapitalExpendituresIncurredButNotYetPaid']}}}, {cutoff: '2026-12-15T00:00:00Z'});
  assert.ok(!s.checks.some(k => k.id === 'fresh:depreciation'));
});

test('a company whose filings are all old is not flagged line by line', () => {
  const s = buildStatements(company(), fm, {cutoff: '2028-01-01T00:00:00Z'});
  assert.ok(!s.checks.some(k => k.id.startsWith('fresh:')));
});

test('a backup line is not flagged while a line it backs up is current', () => {
  const c = company();
  c.facts['us-gaap'].LongTermDebtNoncurrent = {units: {USD: [r(null, '2026-09-30', 900, '10-Q', '2026-10-25')]}};
  c.facts['us-gaap'].LongTermDebt = {units: {USD: [r(null, '2024-12-31', 800, '10-K', '2025-02-01'), r(null, '2025-12-31', 850, '10-K', '2026-02-01')]}};
  c.facts['us-gaap'].DebtInstrumentCarryingAmount = {units: {USD: [r(null, '2024-12-31', 800, '10-Q', '2025-02-01'), r(null, '2025-12-31', 850, '10-Q', '2026-02-01'), r(null, '2026-09-30', 900, '10-Q', '2026-10-25')]}};
  const s = buildStatements(c, fm, {cutoff: '2026-12-15T00:00:00Z'});
  assert.ok(!s.checks.some(k => k.id === 'fresh:debt_total'));
  delete c.facts['us-gaap'].LongTermDebtNoncurrent;
  const s2 = buildStatements(c, fm, {cutoff: '2026-12-15T00:00:00Z'});
  assert.deepEqual(s2.checks.find(k => k.id === 'fresh:debt_total').candidates.map(k => k.concept), ['us-gaap:DebtInstrumentCarryingAmount']);
});

test('taxonomy suggestions: a part of an approved tag that goes on after the line stops is listed, never used', () => {
  const cf = company();
  // Current debt stops at 2025-06-30; LongTermDebtAndCapitalLeaseObligationsCurrent (a part of DebtCurrent in US-GAAP) goes on.
  cf.facts['us-gaap'].DebtCurrent = {units: {USD: [r(null, '2025-03-31', 100, '10-Q', '2025-04-25'), r(null, '2025-06-30', 100, '10-Q', '2025-07-25')]}};
  cf.facts["us-gaap"].LongTermDebtAndCapitalLeaseObligationsCurrent = {units: {USD: [r(null, '2026-06-30', 62, '10-Q', '2026-07-25'), r(null, '2026-09-30', 70, '10-Q', '2026-10-25')]}};
  const s = buildStatements(cf, fm, {cutoff: '2026-12-15T00:00:00Z'});
  const k = s.checks.find(k => k.id === 'fresh:debt_current');
  assert.deepEqual(k.candidates.map(c => [c.concept, c.why]), [['us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent', 'US-GAAP lists it as a part of us-gaap:DebtCurrent']]);
  assert.match(k.warning, /taxonomy suggestions to check against the filings: us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent \(part of us-gaap:DebtCurrent\)/);
  assert.equal(s.lines.debt_current.latest.available, false, 'a suggestion is never used as the value');
});

test('a suggestion Joshua reviewed and rejected is not raised again for that company and line', async () => {
  const {freshnessChecks} = await import('../lib/freshness.mjs');
  // D&A filed each quarter through 2025, then only under a new tag.
  const q = quarters.map(([s, e, f]) => r(s, e, 100, '10-Q', f));
  const cf = {cik: 4, entityName: 'Switcher', facts: {'us-gaap': {
    Revenues: {units: {USD: quarters.map(([s, e, f]) => r(s, e, 1000, '10-Q', f))}},
    DepreciationAndAmortization: {units: {USD: q.slice(0, 4)}}, NewDandA: {units: {USD: q.map(x => ({...x, accn: x.accn + 'n'}))}}}}};
  const run = rev => { const s = buildStatements(cf, fm, {cutoff: '2026-12-15T00:00:00Z'});
    const lines = s.lines; lines.depreciation.ttm = {available: false, reason: 'Too old'};
    return {lines, k: freshnessChecks(cf, fm, lines, '2026-12-15T00:00:00Z', rev).find(k => k.id === 'fresh:depreciation')}; };
  const before = run({rejected: []});
  assert.deepEqual(before.k.candidates.map(c => c.concept), ['us-gaap:NewDandA']);
  const {k, lines} = run({rejected: [{cik: 4, line: 'depreciation', concepts: ['us-gaap:NewDandA']}]});
  assert.deepEqual(k.candidates, []);
  assert.deepEqual(k.rejected, ['us-gaap:NewDandA']);
  assert.match(k.warning, /suggestions reviewed and rejected: us-gaap:NewDandA/);
  assert.match(lines.depreciation.ttm.reason, /were reviewed and are a different figure/);
  // Another company with the same tag still gets the suggestion.
  assert.deepEqual(run({rejected: [{cik: 9, line: 'depreciation', concepts: ['us-gaap:NewDandA']}]}).k.candidates.map(c => c.concept), ['us-gaap:NewDandA']);
});

test('the reviewed-tags file names real lines', async () => {
  const {loadReviewed} = await import('../lib/freshness.mjs');
  for (const r of loadReviewed().rejected) {
    assert.ok(fm.lines[r.line], `${r.ticker}: unknown line ${r.line}`);
    for (const c of r.concepts) assert.ok(!fm.lines[r.line].concepts.includes(c), `${r.ticker}: ${c} is an approved tag`);
  }
});
