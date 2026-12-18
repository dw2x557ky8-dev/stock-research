// FC-1: figures a company does not tag, rebuilt only from the arithmetic its own filing declares.
//
// A filing's calculation linkbase says how its lines add up (TJX: pretax income = revenue - cost of
// sales - SG&A + net interest). When an approved line is missing, it is rebuilt from filed values
// using those relationships, and kept only if the result ties to a total the company did file.
// Nothing here picks a new tag for a line: the US-GAAP taxonomy is used only to say which of a
// filing's lines are operating and which are not.
//
//   operating_income  pretax income's parts on the income statement that the taxonomy places under
//                     operating income (revenue, costs, operating expenses), leaving out write-downs
//                     of investments (recorded beside the figure); ties when the operating
//                     and non-operating parts add up to the filed pretax income.
//   pretax_income     the domestic and foreign parts a filing adds together (Oracle tags only these);
//                     ties to net income + income tax.
//   debt_noncurrent   approved debt tags that the balance sheet adds into liabilities outside current
//                     liabilities (Adobe files its long-term debt as LongTermDebt there).
//   short_investments the securities tags that the balance sheet adds into current assets (Nvidia files
//                     marketable debt and equity securities as two current lines from 2026); summed.
import fs from 'node:fs';
import {periodType, PERIODIC_FORMS, sourceOf} from './facts.mjs';

export const METHOD = 'FC-1';
const TOLERANCE = 0.005;
const G = name => `us-gaap:${name}`;
const DOMESTIC = G('IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'), FOREIGN = G('IncomeLossFromContinuingOperationsBeforeIncomeTaxesForeign');
// Approved by Joshua 2026-12-18 for short_investments, read only where the balance sheet adds them into
// current assets: EquitySecuritiesFvNi is also Berkshire's whole stock portfolio, outside any current subtotal.
export const CURRENT_SECURITIES = [G('DebtSecuritiesCurrent'), G('EquitySecuritiesFvNi')];
const LIABILITY_TOTALS = [G('Liabilities'), G('LiabilitiesNoncurrent'), G('LiabilitiesAndStockholdersEquity')];
const close = (a, b) => Math.abs(a - b) <= TOLERANCE * Math.max(Math.abs(a), Math.abs(b), 1);

export function loadTaxonomy(file = new URL('../config/taxonomy/us-gaap-2026-calc.json', import.meta.url)) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Operating and non-operating concepts, from the taxonomy's calculation tree: everything under
// operating income, revenues and costs is operating; everything under non-operating income, interest
// and equity-method income is not (the taxonomy lists some interest lines under both; they count as
// non-operating). A line in neither set, such as a company's own tag, blocks the rebuild.
export function incomeClasses(tax) {
  const under = roots => {
    const out = new Set(roots), q = [...roots];
    while (q.length) for (const c of Object.keys(tax.children[q.shift()] ?? {})) if (!out.has(c)) { out.add(c); q.push(c); }
    return out;
  };
  const nonop = under(['NonoperatingIncomeExpense', 'InterestAndDebtExpense', 'IncomeLossFromEquityMethodInvestments', 'InterestRevenueExpenseNet',
    'InterestExpense', 'InterestExpenseNonoperating', 'InvestmentIncomeInterest'].map(G));
  const ops = under(['OperatingIncomeLoss', 'Revenues', 'CostsAndExpenses', 'OperatingExpenses'].map(G));
  // Joshua (2026-12-16): write-downs of investments are left out of operating income, to be shown
  // as a separate value later. The taxonomy places some under operating expenses.
  for (const c of INVESTMENT_WRITE_DOWNS) { ops.delete(c); nonop.add(c); }
  for (const c of nonop) ops.delete(c);
  return {ops, nonop, writeDowns: new Set(INVESTMENT_WRITE_DOWNS)};
}
export const INVESTMENT_WRITE_DOWNS = ['EquityMethodInvestmentOtherThanTemporaryImpairment', 'ImpairmentOfInvestments', 'AffordableHousingProjectInvestmentWriteDownAmount',
  'OtherThanTemporaryImpairmentLossesInvestmentsHeldtomaturitySecurities', 'OtherThanTemporaryImpairmentLossDebtSecuritiesAvailableForSaleRecognizedInEarnings'].map(G);

// Rows of one concept filed in one filing, in USD, before the cutoff.
function rowsIn(cf, concept, accession, cutoff) {
  const [ns, name] = concept.split(':');
  return (cf?.facts?.[ns]?.[name]?.units?.USD ?? []).filter(r => r.accn === accession && typeof r.val === 'number' && (!cutoff || r.filed < cutoff.slice(0, 10)));
}
const valueAt = (cf, concept, accession, period, cutoff) =>
  rowsIn(cf, concept, accession, cutoff).find(r => r.end === period.end && (period.start ? r.start === period.start : !r.start));
const anyIn = (cf, concepts, accession, cutoff) => concepts.some(c => rowsIn(cf, c, accession, cutoff).length);

// Filings whose layout could fill a gap: a recent periodic report that files pretax income but no
// operating income, net income and tax but no pretax income, total debt but no noncurrent debt, or
// securities tags but no short-term investments.
export function layoutNeeds(cf, fm, {cutoff, years = 6} = {}) {
  const since = new Date(Date.parse(cutoff ?? new Date().toISOString()) - years * 365.25 * 864e5).toISOString().slice(0, 10);
  const filings = new Map();
  for (const ns of Object.values(cf?.facts ?? {})) for (const fact of Object.values(ns)) for (const rows of Object.values(fact.units ?? {}))
    for (const r of rows) if (PERIODIC_FORMS.test(r.form ?? '') && r.filed >= since && (!cutoff || r.filed < cutoff.slice(0, 10)) && !filings.has(r.accn)) filings.set(r.accn, {accession: r.accn, form: r.form, filed: r.filed});
  const L = fm.lines, out = [];
  for (const f of filings.values()) {
    const has = concepts => anyIn(cf, concepts, f.accession, cutoff);
    const why = [];
    if (has(L.pretax_income.concepts) && !has(L.operating_income.concepts)) why.push('operating_income');
    if (has(L.net_income.concepts) && has(L.income_tax.concepts) && !has(L.pretax_income.concepts)) why.push('pretax_income');
    if (has(L.debt_total.concepts) && !has(L.debt_noncurrent.concepts)) why.push('debt_noncurrent');
    if (has(CURRENT_SECURITIES) && !has(L.short_investments.concepts)) why.push('short_investments');
    if (why.length) out.push({...f, lines: why});
  }
  return out.sort((a, b) => b.filed.localeCompare(a.filed));
}

// plain: for the page, in everyday words; detail: for the build log, with tags and figures.
const problem = (layout, plain, detail) => ({filing: `${layout.form} ${layout.accession}`, filed: layout.filed, plain, detail});
const fact = (cik, period, value, formula, inputs, extra = {}) => ({period, available: true, value, unit: 'USD',
  calculation: {formula, method: METHOD, ...extra}, inputs: inputs.map(([concept, r]) => sourceOf(cik, concept, r))});
const durationKey = r => { const type = periodType(r.start, r.end); return type && ['Q', 'H', '9M', 'FY'].includes(type) ? {start: r.start, end: r.end, type} : null; };

// Operating income from the income statement's pretax arithmetic. A part with no value for the period
// counts as zero; the tie-out to filed pretax income catches anything missed.
function operatingIncome(cf, cik, layout, fm, classes, cutoff) {
  const roles = new Set(layout.statements.map(s => s.role)), out = [], problems = [];
  const calc = layout.calc.filter(a => roles.has(a.role));
  const pretax = fm.lines.pretax_income.concepts.find(p => calc.some(a => a.from === p));
  if (!pretax) return {out, problems: [problem(layout, 'its income statement does not show how its lines add up to pretax income', `${layout.form} ${layout.accession} files no operating income and its income statement does not add up to pretax income`)]};
  const role = layout.statements.find(s => calc.some(a => a.role === s.role && a.from === pretax)).role;
  const kids = c => calc.filter(a => a.role === role && a.from === c);
  for (const pr of rowsIn(cf, pretax, layout.accession, cutoff)) {
    const period = durationKey(pr);
    if (!period) continue;
    // Expand a subtotal the company tagged without a value (Lennar's total costs) into its parts.
    const terms = [];
    const walk = (c, w, depth) => {
      const r = valueAt(cf, c, layout.accession, period, cutoff);
      if (!r && kids(c).length && depth < 4) { for (const a of kids(c)) walk(a.to, w * a.weight, depth + 1); return; }
      terms.push({concept: c, weight: w, row: r});
    };
    for (const a of kids(pretax)) walk(a.to, a.weight, 0);
    const unknown = terms.filter(t => t.row && !classes.ops.has(t.concept) && !classes.nonop.has(t.concept));
    if (unknown.length) { problems.push(problem(layout, `its income statement has a line the accounting standard does not class as operating or not (${unknown.map(t => t.concept.split(':')[1]).join(', ')})`, `${layout.form} ${layout.accession}: the income statement has ${unknown.map(t => t.concept).join(', ')}, which the US-GAAP taxonomy does not place as operating or non-operating`)); continue; }
    const ops = terms.filter(t => t.row && classes.ops.has(t.concept)), all = terms.filter(t => t.row);
    if (!ops.length) { problems.push(problem(layout, 'its income statement has no operating lines', `${layout.form} ${layout.accession}: no operating lines in the pretax arithmetic`)); continue; }
    const op = ops.reduce((s, t) => s + t.weight * t.row.val, 0), total = all.reduce((s, t) => s + t.weight * t.row.val, 0);
    if (!close(total, pr.val)) { problems.push(problem(layout, 'its income statement lines do not add up to the pretax income it filed', `${layout.form} ${layout.accession}: its parts add to ${total}, not the filed pretax income ${pr.val} for ${period.end}`)); continue; }
    const wd = all.filter(t => classes.writeDowns.has(t.concept));
    out.push(fact(cik, period, op, `operating parts of pretax income as the filing adds them: ${ops.map(t => `${t.weight > 0 ? '+' : '-'} ${t.concept}`).join(' ')}`,
      [...ops.map(t => [t.concept, t.row]), [pretax, pr]], {ties_to: {concept: pretax, value: pr.val}, layout: layout.url,
        ...(wd.length ? {investment_write_downs: wd.map(t => ({concept: t.concept, value: t.weight * t.row.val, accession: t.row.accn}))} : {})}));
  }
  return {out, problems};
}

// Pretax income from the domestic and foreign parts, where the filing itself adds those two together.
function pretaxIncome(cf, cik, layout, fm, cutoff) {
  const out = [], problems = [];
  const parent = [...new Set(layout.calc.filter(a => a.to === DOMESTIC).map(a => a.from))]
    .find(p => { const k = layout.calc.filter(a => a.from === p).map(a => a.to); return k.length === 2 && k.includes(FOREIGN) && layout.calc.filter(a => a.from === p).every(a => a.weight === 1); });
  if (!parent) return {out, problems: [problem(layout, 'it files no pretax total and no domestic and foreign parts that add up to one', `${layout.form} ${layout.accession} files no pretax income and does not add domestic and foreign pretax income together`)]};
  for (const d of rowsIn(cf, DOMESTIC, layout.accession, cutoff)) {
    const period = durationKey(d);
    if (!period) continue;
    const f = valueAt(cf, FOREIGN, layout.accession, period, cutoff);
    const ni = fm.lines.net_income.concepts.map(c => [c, valueAt(cf, c, layout.accession, period, cutoff)]).find(([, r]) => r);
    const tx = fm.lines.income_tax.concepts.map(c => [c, valueAt(cf, c, layout.accession, period, cutoff)]).find(([, r]) => r);
    if (!f || !ni || !tx) continue;
    const v = d.val + f.val;
    if (!close(v, ni[1].val + tx[1].val)) { problems.push(problem(layout, 'its domestic and foreign pretax income do not equal net income plus tax', `${layout.form} ${layout.accession}: domestic + foreign pretax income ${v} does not equal net income + tax ${ni[1].val + tx[1].val} for ${period.end}`)); continue; }
    out.push(fact(cik, period, v, `${DOMESTIC} + ${FOREIGN}, which the filing adds into ${parent}`, [[DOMESTIC, d], [FOREIGN, f], ni, tx],
      {ties_to: {formula: 'net_income + income_tax', value: ni[1].val + tx[1].val}, layout: layout.url}));
  }
  return {out, problems};
}

// Noncurrent debt by position: approved debt tags that a classified balance sheet adds into
// liabilities outside current liabilities.
function noncurrentDebt(cf, cik, layout, fm, cutoff) {
  const roles = new Set(layout.statements.map(s => s.role)), out = [];
  const calc = layout.calc.filter(a => roles.has(a.role));
  const approved = new Set([...fm.lines.debt_total.concepts, ...fm.lines.debt_noncurrent.concepts]);
  const current = new Set(calc.filter(a => a.from === G('LiabilitiesCurrent')).map(a => a.to));
  // An unclassified balance sheet (homebuilders, insurers) has no current liabilities subtotal, so its
  // debt is total debt, not the noncurrent part.
  if (!current.size) return {out, problems: []};
  const placed = [...new Set(calc.filter(a => LIABILITY_TOTALS.includes(a.from) && a.weight === 1 && approved.has(a.to) && !current.has(a.to)).map(a => a.to))];
  if (!placed.length) return {out, problems: []};
  const ends = new Set(placed.flatMap(c => rowsIn(cf, c, layout.accession, cutoff).filter(r => !r.start).map(r => r.end)));
  for (const end of ends) {
    const parts = placed.map(c => [c, valueAt(cf, c, layout.accession, {end}, cutoff)]).filter(([, r]) => r);
    out.push(fact(cik, {end, type: 'I'}, parts.reduce((s, [, r]) => s + r.val, 0),
      `${parts.map(([c]) => c).join(' + ')}, which the balance sheet adds into liabilities outside current liabilities`, parts, {layout: layout.url}));
  }
  return {out, problems: []};
}

// Short-term investments by position: approved securities tags that the balance sheet adds into
// current assets, summed (Nvidia: marketable debt securities + marketable equity securities).
function currentSecurities(cf, cik, layout, fm, cutoff) {
  const roles = new Set(layout.statements.map(s => s.role)), out = [];
  const approved = new Set([...fm.lines.short_investments.concepts, ...CURRENT_SECURITIES]);
  const placed = [...new Set(layout.calc.filter(a => roles.has(a.role) && a.from === G('AssetsCurrent') && a.weight === 1 && approved.has(a.to)).map(a => a.to))];
  if (!placed.length) return {out, problems: []};
  const ends = new Set(placed.flatMap(c => rowsIn(cf, c, layout.accession, cutoff).filter(r => !r.start).map(r => r.end)));
  for (const end of ends) {
    const parts = placed.map(c => [c, valueAt(cf, c, layout.accession, {end}, cutoff)]).filter(([, r]) => r);
    out.push(fact(cik, {end, type: 'I'}, parts.reduce((s, [, r]) => s + r.val, 0),
      `${parts.map(([c]) => c).join(' + ')}, which the balance sheet adds into current assets`, parts, {layout: layout.url}));
  }
  return {out, problems: []};
}

// Rebuilt facts per line, newest filing first, and the reasons a needed rebuild was not possible.
export function rebuildFromLayouts(cf, fm, layouts, {cutoff, tax = loadTaxonomy()} = {}) {
  const cik = String(cf.cik).padStart(10, '0'), classes = incomeClasses(tax);
  const facts = {operating_income: [], pretax_income: [], debt_noncurrent: [], short_investments: []};
  const problems = {operating_income: [], pretax_income: [], debt_noncurrent: [], short_investments: []};
  for (const layout of [...layouts].filter(l => !cutoff || l.filed < cutoff.slice(0, 10)).sort((a, b) => b.filed.localeCompare(a.filed))) {
    const need = new Set(layout.lines ?? Object.keys(facts));
    const runs = {operating_income: () => operatingIncome(cf, cik, layout, fm, classes, cutoff), pretax_income: () => pretaxIncome(cf, cik, layout, fm, cutoff),
      debt_noncurrent: () => noncurrentDebt(cf, cik, layout, fm, cutoff), short_investments: () => currentSecurities(cf, cik, layout, fm, cutoff)};
    for (const [line, run] of Object.entries(runs)) {
      if (!need.has(line)) continue;
      const r = run();
      facts[line].push(...r.out);
      problems[line].push(...r.problems);
    }
  }
  return {facts, problems};
}
