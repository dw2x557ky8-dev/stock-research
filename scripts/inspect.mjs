#!/usr/bin/env node
// Print the raw SEC company facts behind one line, next to what the concept map built from them, to check a
// number against the filings.  node scripts/inspect.mjs TICKER LINE [since YYYY-MM-DD]
// Env: SEC_USER_AGENT.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany} from '../sources/edgar.mjs';
import {buildStatements} from '../lib/statements.mjs';

const [ticker, line, since = '2024-01-01'] = process.argv.slice(2);
const fm = JSON.parse(fs.readFileSync(new URL('../config/concepts.json', import.meta.url)));
const ua = process.env.SEC_USER_AGENT;
const r = resolveCompany((await getJson(TICKERS_URL, {userAgent: ua})).json, ticker);
if (!r.available) { console.log(r.reason); process.exit(1); }
const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
const spec = fm.lines[line];
console.log(`== ${r.ticker} ${r.name} ${line}: raw rows ending on or after ${since}`);
for (const concept of spec.concepts) {
  const [ns, name] = concept.split(':');
  const rows = (facts.facts?.[ns]?.[name]?.units?.[spec.unit] ?? []).filter(x => x.end >= since);
  for (const x of rows) console.log([concept, x.start ?? '', x.end, x.val, x.form, x.fy, x.fp, x.filed, x.accn, x.frame ?? ''].join('\t'));
}
const s = buildStatements(facts, fm, {cutoff: new Date().toISOString()});
console.log(`== built series ending on or after ${since}`);
for (const f of s.lines[line].series.filter(f => f.period.end >= since))
  console.log([f.period.type, f.period.start ?? '', f.period.end, f.value, f.source?.concept ?? f.calculation?.formula, f.source?.accession ?? ''].join('\t'));
console.log('== ttm', JSON.stringify({value: s.lines[line].ttm?.value, period: s.lines[line].ttm?.period, reason: s.lines[line].ttm?.reason}));
