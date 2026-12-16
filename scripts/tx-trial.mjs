#!/usr/bin/env node
// TEMPORARY (taxonomy trial, stage 0): compare today's concept-map figures with what the taxonomy and
// each 10-K's own statement layout and arithmetic give. Read-only; changes nothing in the app.
// node scripts/tx-trial.mjs <dir with per-ticker folders> <taxonomy dir>  -> JSON on stdout
import fs from 'node:fs';
import {readArcs, readInstance} from './tx-lib.mjs';
import {loadTaxonomy} from './tx-tax.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {periodType} from '../lib/facts.mjs';

const [dataDir, taxDir] = process.argv.slice(2);
const fm = JSON.parse(fs.readFileSync(new URL('../config/concepts.json', import.meta.url)));
const tax = loadTaxonomy(taxDir);
const allDesc = (roots) => { const out = new Set(); const q = [...roots]; while (q.length) { const c = q.shift(); for (const [ch] of tax.children.get(c) ?? []) if (!out.has(ch)) { out.add(ch); q.push(ch); } } return out; };
const near = (anchor) => { // the taxonomy's direct parts of an anchor, two levels deep
  const out = new Map();
  for (const [c, w] of tax.children.get(anchor) ?? []) if (w === 1) out.set(c, [anchor, c]);
  return out;
};
const G = c => `us-gaap:${c}`;
const OPS = new Set([...allDesc([G('OperatingIncomeLoss'), G('Revenues'), G('CostsAndExpenses'), G('OperatingExpenses')]), G('OperatingIncomeLoss'), G('Revenues'), G('CostsAndExpenses'), G('OperatingExpenses')]);
const NONOP_ROOTS = [G('NonoperatingIncomeExpense'), G('InterestAndDebtExpense'), G('IncomeLossFromEquityMethodInvestments'), G('InterestRevenueExpenseNet'), G('InterestExpense'), G('InterestExpenseNonoperating'), G('InvestmentIncomeInterest')];
const NONOP = new Set([...allDesc(NONOP_ROOTS), ...NONOP_ROOTS]);
for (const c of NONOP) OPS.delete(c);   // interest lines reachable from both: the taxonomy also lists them under non-operating
const isCustom = c => !/^(us-gaap|dei|srt|country|currency|exch|stpr|naics|sic|invest|ecd):/.test(c);
const SKIP_FAMILY = new Set(['operating_income', 'pretax_income', 'net_income', 'gross_profit', 'total_assets', 'total_liabilities', 'liabilities_and_equity', 'equity', 'equity_with_nci', 'ppe_net', 'operating_cash_flow', 'eps_diluted', 'diluted_shares', 'basic_shares', 'shares_outstanding', 'temporary_equity']);

function filingLayout(dir, accn) {
  const files = fs.readdirSync(dir).filter(f => f.startsWith(accn + '__'));
  const read = f => fs.readFileSync(`${dir}/${f}`, 'utf8');
  const fsum = files.find(f => f.endsWith('FilingSummary.xml'));
  const statementRoles = new Map();
  if (fsum) for (const r of read(fsum).matchAll(/<Report\b[\s\S]*?<\/Report>/g)) {
    const g = t => (r[0].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) ?? [])[1] ?? '';
    if ((g('MenuCategory') === 'Statements' || (g('MenuCategory') === 'Uncategorized' && /statements? of|balance sheets?/i.test(g('ShortName')))) && !/parenthetical/i.test(g('ShortName'))) statementRoles.set(g('Role'), g('ShortName'));
  }
  const xmls = files.filter(f => /(_cal\.xml|_pre\.xml|\.xsd)$/.test(f)).map(read);
  const calc = xmls.flatMap(x => readArcs(x, 'calculationArc')).filter(a => statementRoles.has(a.role));
  const pre = xmls.flatMap(x => readArcs(x, 'presentationArc')).filter(a => statementRoles.has(a.role));
  const onFace = new Map();
  for (const a of pre) onFace.set(a.to, statementRoles.get(a.role));
  const inst = files.find(f => f.endsWith('_htm.xml'));
  return {statementRoles, calc, onFace, instance: inst ? readInstance(read(inst)) : null};
}

// Filed value of a concept for one 10-K's fiscal-year period (duration) or year-end (instant).
function filed(cf, inst, concept, accn, fy) {
  const [ns, name] = concept.split(':');
  const units = cf.facts?.[ns]?.[name]?.units;
  if (units) for (const [u, rows] of Object.entries(units)) {
    if (!/^USD$/.test(u)) continue;
    const r = rows.find(r => r.accn === accn && r.end === fy.end && (r.start ? r.start === fy.start : true));
    if (r) return {value: r.val, concept, instant: !r.start};
  }
  if (inst) { const r = inst.find(r => r.concept === concept && r.end === fy.end && (!r.start || r.start === fy.start)); if (r) return {value: r.value, concept, instant: !r.start, fromInstance: true}; }
  return null;
}
const ancestorsInFiling = (calc, c) => { const out = new Set(); const q = [c]; while (q.length) { const x = q.shift(); for (const a of calc) if (a.to === x && !out.has(a.from)) { out.add(a.from); q.push(a.from); } } return out; };

const report = [];
for (const t of fs.readdirSync(dataDir).filter(d => fs.existsSync(`${dataDir}/${d}/filings.json`))) {
  const dir = `${dataDir}/${t}`, cf = JSON.parse(fs.readFileSync(`${dir}/companyfacts.json`)), meta = JSON.parse(fs.readFileSync(`${dir}/filings.json`));
  const st = buildStatements(cf, fm, {cutoff: new Date().toISOString()});
  const tenKs = meta.filings.filter(f => f.form === '10-K' && f.files.length).slice(0, 5);
  const company = {ticker: t, name: meta.name, years: []};
  for (const k of tenKs) {
    const lay = filingLayout(dir, k.accn);
    // The fiscal year this 10-K reports: its net income (or revenue) row for the report date.
    const ni = (cf.facts['us-gaap']?.NetIncomeLoss?.units?.USD ?? cf.facts['us-gaap']?.ProfitLoss?.units?.USD ?? []).find(r => r.accn === k.accn && r.end === k.report && periodType(r.start, r.end) === 'FY');
    if (!ni) { company.years.push({accn: k.accn, report: k.report, error: 'no FY net income row in company facts'}); continue; }
    const fy = {start: ni.start, end: ni.end};
    const year = {accn: k.accn, fy: fy.end, statements: [...lay.statementRoles.values()], lines: {}, exceptions: [], position: []};
    for (const [line, spec] of Object.entries(fm.lines)) {
      if (spec.unit !== 'USD') continue;
      const s = st.lines[line].series.find(f => f.period.end === fy.end && (spec.kind === 'instant' ? f.period.type === 'I' : f.period.type === 'FY'));
      const today = s?.available ? {value: s.value, concept: s.source?.concept ?? s.calculation?.formula} : null;
      let tx = null;
      // 1. An approved tag filed in this 10-K.
      for (const c of spec.concepts) { const v = filed(cf, lay.instance, c, k.accn, fy); if (v) { tx = {...v, how: 'approved tag'}; break; } }
      // 2. Family lines: the taxonomy's parts of an approved tag, shown on this 10-K's statements.
      if (!tx && !SKIP_FAMILY.has(line)) {
        const fam = new Map(); for (const a of spec.concepts) for (const [c, p] of near(a)) if (!spec.concepts.includes(c)) fam.set(c, p);
        const hits = [...fam].filter(([c]) => lay.onFace.has(c)).map(([c, p]) => ({...filed(cf, lay.instance, c, k.accn, fy), path: p})).filter(h => h.value !== undefined);
        if (hits.length === 1) tx = {value: hits[0].value, concept: hits[0].concept, how: `taxonomy part: ${hits[0].path.map(x => x.split(':')[1]).join(' > ')}`};
        else if (hits.length > 1) {
          // Sum only parts that the filing itself adds into the same total.
          const parents = hits.map(h => new Set(lay.calc.filter(a => a.to === h.concept).map(a => a.from)));
          const common = [...parents[0]].filter(p => parents.every(s => s.has(p)));
          tx = common.length ? {value: hits.reduce((a, h) => a + h.value, 0), concept: hits.map(h => h.concept).join(' + '), how: `sum of taxonomy parts the filing adds into ${common[0]}`}
            : {value: null, concept: hits.map(h => h.concept).join(', '), how: 'several taxonomy parts, filing does not add them together: exception'};
        }
      }
      // 2b. Noncurrent debt by position: a debt tag the balance sheet adds into liabilities outside current liabilities.
      if (!tx && line === 'debt_noncurrent') {
        const debtTags = new Set([G('LongTermDebt'), G('LongTermDebtNoncurrent'), ...near(G('LongTermDebtNoncurrent')).keys(), ...near(G('LongTermDebt')).keys()]);
        const hits = lay.calc.filter(a => debtTags.has(a.to) && [G('Liabilities'), G('LiabilitiesNoncurrent'), G('LiabilitiesAndStockholdersEquity')].includes(a.from))
          .map(a => filed(cf, lay.instance, a.to, k.accn, fy)).filter(Boolean);
        if (hits.length) tx = {value: hits.reduce((x, h) => x + h.value, 0), concept: hits.map(h => h.concept).join(' + '), how: 'by position: the balance sheet adds it into liabilities outside current liabilities'};
      }
      // 3. Operating income rebuilt from the filing's own pretax arithmetic.
      if (!tx && line === 'operating_income') {
        const ptags = fm.lines.pretax_income.concepts.concat(['us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic']);
        const ptag = ptags.find(p => lay.calc.some(a => a.from === p));
        if (ptag) {
          const parts = lay.calc.filter(a => a.from === ptag);
          const pv = filed(cf, lay.instance, ptag, k.accn, fy);
          let op = 0, nonop = 0; const unknown = [], used = [];
          for (const a of parts) {
            const v = filed(cf, lay.instance, a.to, k.accn, fy);
            if (!v) { unknown.push(`${a.to} (no value)`); continue; }
            if (NONOP.has(a.to)) nonop += a.weight * v.value; else if (OPS.has(a.to)) { op += a.weight * v.value; used.push(`${a.weight > 0 ? '+' : '-'}${a.to.split(':')[1]}`); } else unknown.push(a.to);
          }
          if (unknown.length) tx = {value: null, how: `rebuild blocked: cannot classify ${unknown.join(', ')}: exception`};
          else if (!used.length) tx = {value: null, how: 'rebuild blocked: no operating lines in the pretax arithmetic: exception'};
          else { const ties = pv && Math.abs(op + nonop - pv.value) <= 0.005 * Math.abs(pv.value); tx = {value: ties ? op : null, concept: used.join(' '), how: ties ? `rebuilt from the filing's pretax arithmetic, ties to filed pretax ${pv.value}` : `rebuilt ${op} but does not tie to pretax: exception`}; }
        } else tx = {value: null, how: 'no operating income tag and no pretax arithmetic in the filing: exception'};
      }
      // 4. Pretax rebuilt from parts the filing adds (domestic + foreign) or net income + tax.
      if (!tx && line === 'pretax_income') {
        const dom = filed(cf, lay.instance, G('IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'), k.accn, fy), fo = filed(cf, lay.instance, G('IncomeLossFromContinuingOperationsBeforeIncomeTaxesForeign'), k.accn, fy);
        const n = filed(cf, lay.instance, G('NetIncomeLoss'), k.accn, fy), tx_ = filed(cf, lay.instance, G('IncomeTaxExpenseBenefit'), k.accn, fy);
        if (dom && fo) { const v = dom.value + fo.value; const ties = n && tx_ && Math.abs(v - (n.value + tx_.value)) <= 0.005 * Math.abs(v); tx = {value: v, concept: 'Domestic + Foreign', how: `taxonomy parts of pretax${ties ? ', ties to net income + tax' : ' (no tie-out: net income + tax differs, e.g. minority interest)'}`}; }
      }
      // Position check: debt tags today's map reads, and which side of the balance sheet the filing puts them.
      if (['debt_current', 'debt_noncurrent', 'commercial_paper'].includes(line) && (today || tx)) {
        const c = (tx?.how === 'approved tag' ? tx.concept : today?.concept);
        if (c && lay.calc.length) { const anc = ancestorsInFiling(lay.calc, c); const cur = anc.has(G('LiabilitiesCurrent')); const want = line !== 'debt_noncurrent';
          if (anc.size && cur !== want) year.position.push({line, concept: c, filingSays: cur ? 'current liabilities' : 'noncurrent liabilities'}); }
      }
      year.lines[line] = {today, tx};
    }
    // Exceptions: company-made tags on the face statements with a value this year.
    for (const [c, stmt] of lay.onFace) if (isCustom(c)) { const v = filed(cf, lay.instance, c, k.accn, fy); year.exceptions.push({concept: c, statement: stmt, ...(v ? {value: v.value} : {value: lay.instance ? null : 'not read (instance fetched for latest 10-K only)'})}); }
    company.years.push(year);
  }
  report.push(company);
}
console.log(JSON.stringify(report, null, 1));
