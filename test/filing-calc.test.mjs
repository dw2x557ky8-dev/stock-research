import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {calculationArcs, statementRoles, conceptOf} from '../lib/linkbase.mjs';
import {incomeClasses, layoutNeeds, loadTaxonomy, rebuildFromLayouts} from '../lib/filing-calc.mjs';
import {buildStatements} from '../lib/statements.mjs';

const fm = JSON.parse(fs.readFileSync(new URL('../config/concepts.json', import.meta.url)));
const tax = loadTaxonomy();
const cutoff = '2026-12-15T00:00:00Z';
const K = '0000000005-26-000001', IS = 'http://x/role/Income', BS = 'http://x/role/Balance', NOTE = 'http://x/role/TaxNote';
const fy = (val, accn = K) => ({start: '2025-02-02', end: '2026-01-31', val, accn, fy: 2025, fp: 'FY', form: '10-K', filed: '2026-03-20'});
const at = (end, val, accn = K) => ({end, val, accn, fy: 2025, fp: 'FY', form: '10-K', filed: '2026-03-20'});
const g = c => `us-gaap:${c}`;
const arc = (role, from, to, weight = 1) => ({role, from: g(from), to: to.includes(':') ? to : g(to), weight});
const PRE = 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest';
// A TJX-like retailer: no operating income tag; pretax = revenue - cost of sales - SG&A + net interest.
const retailer = (extra = {}) => ({cik: 5, entityName: 'Retailer', facts: {'us-gaap': {
  RevenueFromContractWithCustomerIncludingAssessedTax: {units: {USD: [fy(56000)]}}, CostOfGoodsAndServicesSold: {units: {USD: [fy(39000)]}},
  SellingGeneralAndAdministrativeExpense: {units: {USD: [fy(9800)]}}, InterestRevenueExpenseNet: {units: {USD: [fy(120)]}},
  [PRE]: {units: {USD: [fy(7320)]}}, IncomeTaxExpenseBenefit: {units: {USD: [fy(1800)]}}, NetIncomeLoss: {units: {USD: [fy(5520)]}}, ...extra}}});
const layout = (calc, extra = {}) => ({format: 'filing-layout/1', accession: K, form: '10-K', filed: '2026-03-20', url: 'https://www.sec.gov/Archives/edgar/data/5/000000000526000001/',
  statements: [{role: IS, name: 'Consolidated Statements of Income'}, {role: BS, name: 'Consolidated Balance Sheets'}], calc, ...extra});
const incomeCalc = [arc(IS, PRE, 'RevenueFromContractWithCustomerIncludingAssessedTax'), arc(IS, PRE, 'CostOfGoodsAndServicesSold', -1),
  arc(IS, PRE, 'SellingGeneralAndAdministrativeExpense', -1), arc(IS, PRE, 'InterestRevenueExpenseNet'), arc(IS, 'NetIncomeLoss', PRE), arc(IS, 'NetIncomeLoss', 'IncomeTaxExpenseBenefit', -1)];

test('linkbase reading: single-quoted attributes, prefixed concepts, statement roles', () => {
  const xml = `<link:calculationLink xlink:role='http://x/role/Income' xlink:type='extended'>
    <link:loc xlink:href='https://xbrl.fasb.org/us-gaap/2026/elts/us-gaap-2026.xsd#us-gaap_Revenues' xlink:label='a' xlink:type='locator'/>
    <link:loc xlink:href="tjx-20260131.xsd#tjx_OtherThing" xlink:label="b" xlink:type="locator"/>
    <link:calculationArc xlink:from='a' xlink:to='b' weight='-1.0' order='1' xlink:type='arc'/></link:calculationLink>`;
  assert.deepEqual(calculationArcs(xml), [{role: IS, from: 'us-gaap:Revenues', to: 'tjx:OtherThing', weight: -1}]);
  assert.equal(conceptOf('x.xsd#srt_Foo_Bar'), 'srt:Foo_Bar');
  const summary = ['<Report instance="a.htm"><ShortName>Consolidated Statements of Income</ShortName><MenuCategory>Uncategorized</MenuCategory><Role>r1</Role></Report>',
    '<Report><ShortName>Consolidated Balance Sheets</ShortName><MenuCategory>Statements</MenuCategory><Role>r2</Role></Report>',
    '<Report><ShortName>Consolidated Balance Sheets (Parenthetical)</ShortName><MenuCategory>Statements</MenuCategory><Role>r3</Role></Report>',
    '<Report><ShortName>Leases</ShortName><MenuCategory>Notes</MenuCategory><Role>r4</Role></Report>'].join('');
  assert.deepEqual(statementRoles(summary).map(s => s.role), ['r1', 'r2']);
});

test('the taxonomy places revenue and costs as operating, interest as non-operating', () => {
  const c = incomeClasses(tax);
  for (const x of ['RevenueFromContractWithCustomerIncludingAssessedTax', 'CostOfGoodsAndServicesSold', 'SellingGeneralAndAdministrativeExpense', 'CostOfRevenue']) assert.ok(c.ops.has(g(x)), x);
  for (const x of ['InterestRevenueExpenseNet', 'InterestExpense', 'NonoperatingIncomeExpense', 'InvestmentIncomeInterest']) assert.ok(c.nonop.has(g(x)) && !c.ops.has(g(x)), x);
});

test('operating income is rebuilt from the filing\'s pretax arithmetic and ties to filed pretax income', () => {
  const cf = retailer();
  const needs = layoutNeeds(cf, fm, {cutoff});
  assert.deepEqual(needs.map(n => [n.accession, n.lines]), [[K, ['operating_income']]]);
  const s = buildStatements(cf, fm, {cutoff, layouts: [{...layout(incomeCalc), lines: needs[0].lines}]});
  const oi = s.lines.operating_income.series.find(f => f.period.type === 'FY');
  assert.equal(oi.value, 56000 - 39000 - 9800);
  assert.equal(oi.calculation.method, 'FC-1');
  assert.deepEqual(oi.calculation.ties_to, {concept: g(PRE), value: 7320});
  assert.deepEqual(oi.inputs.map(i => i.concept), [g('RevenueFromContractWithCustomerIncludingAssessedTax'), g('CostOfGoodsAndServicesSold'), g('SellingGeneralAndAdministrativeExpense'), g(PRE)]);
  assert.ok(oi.inputs.every(i => i.accession === K && i.filed === '2026-03-20'));
  assert.ok(!s.checks.some(k => k.id.startsWith('rebuild:')));
  // Without the layout the line stays blank, as before.
  assert.equal(buildStatements(cf, fm, {cutoff}).lines.operating_income.series.length, 0);
});

test('a write-down of an investment is left out of operating income and recorded beside it', () => {
  const cf = retailer({EquityMethodInvestmentOtherThanTemporaryImpairment: {units: {USD: [fy(218)]}}, [PRE]: {units: {USD: [fy(7102)]}}});
  const calc = [...incomeCalc, arc(IS, PRE, 'EquityMethodInvestmentOtherThanTemporaryImpairment', -1)];
  const oi = rebuildFromLayouts(cf, fm, [layout(calc)], {cutoff, tax}).facts.operating_income[0];
  assert.equal(oi.value, 56000 - 39000 - 9800);
  assert.deepEqual(oi.calculation.investment_write_downs, [{concept: g('EquityMethodInvestmentOtherThanTemporaryImpairment'), value: -218, accession: K}]);
});

test('a company tag the taxonomy cannot place blocks the rebuild, with the reason', () => {
  const cf = retailer();
  const calc = [...incomeCalc, arc(IS, PRE, 'rtl:OtherIncomeAndLosses')];
  // A company tag with no value in the period counts as zero; the tie-out still holds.
  assert.equal(rebuildFromLayouts(cf, fm, [layout(calc)], {cutoff, tax}).facts.operating_income.length, 1);
  // With a value it cannot be placed, so nothing is rebuilt.
  cf.facts.rtl = {OtherIncomeAndLosses: {units: {USD: [fy(10)]}}};
  cf.facts['us-gaap'][PRE].units.USD = [fy(7330)];
  const r = rebuildFromLayouts(cf, fm, [layout(calc)], {cutoff, tax});
  assert.equal(r.facts.operating_income.length, 0);
  assert.match(r.problems.operating_income[0].detail, /rtl:OtherIncomeAndLosses, which the US-GAAP taxonomy does not place/);
});

test('parts that do not add up to the filed pretax income are not used', () => {
  const cf = retailer({[PRE]: {units: {USD: [fy(7500)]}}});
  const s = buildStatements(cf, fm, {cutoff, layouts: [{...layout(incomeCalc), lines: ['operating_income']}]});
  assert.equal(s.lines.operating_income.series.length, 0);
  const k = s.checks.find(k => k.id === 'rebuild:operating_income');
  assert.match(k.detail, /add to 7320, not the filed pretax income 7500/);
  // The page explains the blank where it is, in plain words.
  assert.match(s.lines.operating_income.ttm.reason, /could not be rebuilt from the company's own figures: in its 10-K filed 2026-03-20, its income statement lines do not add up to the pretax income it filed/);
});

test('pretax income from the domestic and foreign parts the filing adds together, tied to net income + tax', () => {
  const cf = retailer();
  delete cf.facts['us-gaap'][PRE];
  cf.facts['us-gaap'].IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic = {units: {USD: [fy(5000)]}};
  cf.facts['us-gaap'].IncomeLossFromContinuingOperationsBeforeIncomeTaxesForeign = {units: {USD: [fy(2320)]}};
  const calc = [arc(NOTE, 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'),
    arc(NOTE, 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesForeign')];
  assert.deepEqual(layoutNeeds(cf, fm, {cutoff})[0].lines, ['pretax_income']);
  const p = rebuildFromLayouts(cf, fm, [{...layout(calc), lines: ['pretax_income']}], {cutoff, tax}).facts.pretax_income;
  assert.equal(p[0].value, 7320);
  assert.equal(p[0].calculation.ties_to.value, 7320);
  // Off by more than 0.5% from net income + tax: not used.
  cf.facts['us-gaap'].NetIncomeLoss.units.USD = [fy(5000)];
  assert.equal(rebuildFromLayouts(cf, fm, [{...layout(calc), lines: ['pretax_income']}], {cutoff, tax}).facts.pretax_income.length, 0);
});

test('noncurrent debt by where a classified balance sheet places an approved debt tag', () => {
  const cf = {cik: 6, entityName: 'Software', facts: {'us-gaap': {LongTermDebt: {units: {USD: [at('2026-01-31', 4129)]}}, DebtCurrent: {units: {USD: [at('2026-01-31', 1500)]}}}}};
  const needs = layoutNeeds(cf, fm, {cutoff});
  assert.deepEqual(needs[0].lines, ['debt_noncurrent']);
  const calc = [arc(BS, 'LiabilitiesCurrent', 'DebtCurrent'), arc(BS, 'LiabilitiesCurrent', 'AccountsPayableCurrent'), arc(BS, 'Liabilities', 'LiabilitiesCurrent'), arc(BS, 'Liabilities', 'LongTermDebt')];
  const s = buildStatements(cf, fm, {cutoff, layouts: [{...layout(calc), lines: needs[0].lines}]});
  const d = s.lines.debt_noncurrent.series.at(-1);
  assert.deepEqual([d.period.end, d.value], ['2026-01-31', 4129]);
  assert.match(d.calculation.formula, /us-gaap:LongTermDebt, which the balance sheet adds into liabilities outside current liabilities/);
  // An unclassified balance sheet (no current liabilities subtotal): the tag is total debt, left as it is.
  const flat = [arc(BS, 'Liabilities', 'LongTermDebt'), arc(BS, 'Liabilities', 'AccountsPayableCurrent')];
  assert.equal(rebuildFromLayouts(cf, fm, [{...layout(flat), lines: ['debt_noncurrent']}], {cutoff, tax}).facts.debt_noncurrent.length, 0);
});

test('short-term investments: securities lines the balance sheet adds into current assets, summed', () => {
  const cf = {cik: 7, entityName: 'Chips', facts: {'us-gaap': {DebtSecuritiesCurrent: {units: {USD: [at('2026-01-31', 24423)]}}, EquitySecuritiesFvNi: {units: {USD: [at('2026-01-31', 44219)]}}}}};
  const needs = layoutNeeds(cf, fm, {cutoff});
  assert.deepEqual(needs[0].lines, ['short_investments']);
  const calc = [arc(BS, 'AssetsCurrent', 'CashAndCashEquivalentsAtCarryingValue'), arc(BS, 'AssetsCurrent', 'DebtSecuritiesCurrent'), arc(BS, 'AssetsCurrent', 'EquitySecuritiesFvNi'), arc(BS, 'Assets', 'AssetsCurrent')];
  const s = buildStatements(cf, fm, {cutoff, layouts: [{...layout(calc), lines: needs[0].lines}]});
  const v = s.lines.short_investments.series.at(-1);
  assert.deepEqual([v.period.end, v.value], ['2026-01-31', 24423 + 44219]);
  assert.match(v.calculation.formula, /DebtSecuritiesCurrent \+ us-gaap:EquitySecuritiesFvNi, which the balance sheet adds into current assets/);
  // Equity securities outside current assets (Berkshire's portfolio): not short-term investments.
  const outside = [arc(BS, 'AssetsCurrent', 'DebtSecuritiesCurrent'), arc(BS, 'Assets', 'EquitySecuritiesFvNi'), arc(BS, 'Assets', 'AssetsCurrent')];
  const r = rebuildFromLayouts(cf, fm, [{...layout(outside), lines: ['short_investments']}], {cutoff, tax}).facts.short_investments;
  assert.deepEqual(r.map(f => f.value), [24423]);
  const none = [arc(BS, 'Assets', 'EquitySecuritiesFvNi')];
  assert.equal(rebuildFromLayouts(cf, fm, [{...layout(none), lines: ['short_investments']}], {cutoff, tax}).facts.short_investments.length, 0);
});

test('the vendored taxonomy file matches its recorded source', () => {
  assert.equal(tax.format, 'taxonomy-calc/1');
  assert.equal(tax.url, 'https://xbrl.fasb.org/us-gaap/2026/us-gaap-2026.zip');
  assert.match(tax.zip_sha256, /^[0-9a-f]{64}$/);
  assert.equal(tax.children[g('OperatingIncomeLoss')][g('GrossProfit')], 1);
});
