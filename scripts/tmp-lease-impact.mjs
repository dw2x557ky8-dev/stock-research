// Temporary: ROIC and durability for every tracked company, main (base/) vs this branch.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany} from '../sources/edgar.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const load = async dir => ({S: await import(`${dir}/lib/statements.mjs`), P: await import(`${dir}/lib/part1.mjs`), B: await import(`${dir}/lib/buffett.mjs`),
  fm: JSON.parse(fs.readFileSync(`${dir}/config/concepts.json`)), p1: JSON.parse(fs.readFileSync(`${dir}/config/part1.json`)), v4: JSON.parse(fs.readFileSync(`${dir}/config/val4.json`))});
const root = new URL('..', import.meta.url).pathname;
const base = await load(root + 'base'), head = await load(root.replace(/\/$/, ''));
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json, cutoff = new Date().toISOString();
const run = (m, facts) => { const s = m.S.buildStatements(facts, m.fm, {cutoff}); const p = m.P.buildPart1(s, m.p1); const d = m.B.durability(s.lines, p, m.v4);
  const a = p.metrics.find(x => x.id === 'roic').annual; return {roic: a.map(f => f.available ? Math.round(f.value) : 'na'), why: a.filter(f => !f.available).map(f => f.reason)[0], avg: d.checks.roic.average_percent, check: d.checks.roic.available ? (d.checks.roic.pass ? 'pass' : 'fail') : 'n/a', state: d.state}; };
for (const {ticker} of JSON.parse(fs.readFileSync(root + 'config/coverage.json')).companies) {
  const r = resolveCompany(tickers, ticker); if (!r.available) { console.log(ticker, r.reason); continue; }
  await new Promise(s => setTimeout(s, 300));
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  const a = run(base, facts), b = run(head, facts);
  console.log(`ROW|${ticker}|${a.roic.join(' ')}|${a.avg ?? '-'}|${a.check}|${a.state}|${b.roic.join(' ')}|${b.avg ?? '-'}|${b.check}|${b.state}|${b.why ?? ''}`);
}
