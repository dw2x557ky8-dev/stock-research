// Temporary: for every tracked company, compare debt and ROIC with and without us-gaap:LineOfCredit as a short-term borrowings fallback.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany} from '../sources/edgar.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {buildPart1} from '../lib/part1.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const read = p => JSON.parse(fs.readFileSync(new URL(p, import.meta.url)));
const fm = read('../config/concepts.json'), p1c = read('../config/part1.json');
const fm2 = structuredClone(fm); fm2.lines.commercial_paper.concepts.push('us-gaap:LineOfCredit');
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
const cutoff = new Date().toISOString();
for (const {ticker} of read('../config/coverage.json').companies) {
  const r = resolveCompany(tickers, ticker); if (!r.available) { console.log(ticker, r.reason); continue; }
  await new Promise(s => setTimeout(s, 300));
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  const run = m => { const s = buildStatements(facts, m, {cutoff}); const p = buildPart1(s, p1c);
    return {roic: p.metrics.find(x => x.id === 'roic').annual.map(f => f.available ? f.value : 'na'), debt: p.metrics.find(x => x.id === 'debt')?.latest?.value,
      cp: s.lines.commercial_paper.series.filter(f => f.available).map(f => `${f.period.end}=${f.value}`)}; };
  const a = run(fm), b = run(fm2);
  const changed = JSON.stringify(a.roic) !== JSON.stringify(b.roic) || a.debt !== b.debt;
  const newCp = b.cp.filter(x => !a.cp.includes(x));
  console.log(`${ticker}: ${changed ? 'CHANGED' : 'same'} roic ${JSON.stringify(a.roic)} -> ${JSON.stringify(b.roic)} debt ${a.debt} -> ${b.debt}; new short-term borrowing points (last 8): ${newCp.slice(-8).join(' ')}`);
}
