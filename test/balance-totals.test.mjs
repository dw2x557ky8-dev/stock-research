import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildStatements} from '../lib/statements.mjs';

const fm = JSON.parse(fs.readFileSync(new URL('../config/concepts.json', import.meta.url)));
let n = 0;
const r = (end, val, form, filed) => ({end, val, accn: `0000000005-26-${String(++n).padStart(6, '0')}`, fy: null, fp: null, form, filed});
const usd = rows => ({units: {USD: rows}});

// Lennar's August 2026 10-Q: total assets and total liabilities only by segment, the total of
// liabilities and equity and total equity as usual.
test('total assets and liabilities come from the balance sheet total when not filed (FM-12)', () => {
  const s = buildStatements({cik: 5, entityName: 'Builder', facts: {'us-gaap': {
    Assets: usd([r('2026-05-31', 33701, '10-Q', '2026-07-01')]),
    Liabilities: usd([r('2026-05-31', 11936, '10-Q', '2026-07-01')]),
    LiabilitiesAndStockholdersEquity: usd([r('2026-05-31', 33701, '10-Q', '2026-07-01'), r('2026-08-31', 33378, '10-Q', '2026-10-02')]),
    StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: usd([r('2026-05-31', 21765, '10-Q', '2026-07-01'), r('2026-08-31', 21696, '10-Q', '2026-10-02')]),
  }}}, fm, {cutoff: '2026-12-15T00:00:00Z'});
  const a = s.lines.total_assets.latest, l = s.lines.total_liabilities.latest;
  assert.equal(a.period.end, '2026-08-31');
  assert.equal(a.value, 33378);
  assert.equal(a.calculation.method, 'FM-12');
  assert.equal(l.value, 33378 - 21696);
  assert.equal(l.calculation.formula, 'liabilities_and_equity - equity_with_nci');
  // A filed value is kept.
  assert.equal(s.lines.total_liabilities.series.find(f => f.period.end === '2026-05-31').source.concept, 'us-gaap:Liabilities');
  assert.ok(!s.checks.some(k => k.id === 'fresh:total_assets' || k.id === 'fresh:total_liabilities'));
});

test('temporary equity is subtracted from the total along with equity', () => {
  const s = buildStatements({cik: 6, entityName: 'Mezz', facts: {'us-gaap': {
    Liabilities: usd([r('2026-05-31', 340, '10-Q', '2026-07-01')]),
    LiabilitiesAndStockholdersEquity: usd([r('2026-08-31', 1000, '10-Q', '2026-10-02')]),
    StockholdersEquity: usd([r('2026-08-31', 600, '10-Q', '2026-10-02')]),
    TemporaryEquityCarryingAmountAttributableToParent: usd([r('2026-08-31', 50, '10-Q', '2026-10-02')]),
  }}}, fm, {cutoff: '2026-12-15T00:00:00Z'});
  assert.equal(s.lines.total_liabilities.latest.value, 350);
});

test('a company that never files total liabilities keeps it blank', () => {
  const s = buildStatements({cik: 7, entityName: 'NoTotal', facts: {'us-gaap': {
    Assets: usd([r('2026-08-31', 1000, '10-Q', '2026-10-02')]),
    LiabilitiesAndStockholdersEquity: usd([r('2026-08-31', 1000, '10-Q', '2026-10-02')]),
    StockholdersEquity: usd([r('2026-08-31', 600, '10-Q', '2026-10-02')]),
  }}}, fm, {cutoff: '2026-12-15T00:00:00Z'});
  assert.equal(s.lines.total_liabilities.latest.available, false);
  assert.equal(s.lines.total_assets.latest.source.concept, 'us-gaap:Assets');
});
