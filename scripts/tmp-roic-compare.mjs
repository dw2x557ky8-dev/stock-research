// Temporary: main (base/) vs this branch for every tracked company: ROIC per year, durability, and
// how many fiscal years each main line has (to catch any other effect of the fiscal-year fix).
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany} from '../sources/edgar.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const load = async dir => ({S: await import(`${dir}/lib/statements.mjs`), P: await import(`${dir}/lib/part1.mjs`), B: await import(`${dir}/lib/buffett.mjs`),
  fm: JSON.parse(fs.readFileSync(`${dir}/config/concepts.json`)), p1: JSON.parse(fs.readFileSync(`${dir}/config/part1.json`)), v4: JSON.parse(fs.readFileSync(`${dir}/config/val4.json`))});
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const base = await load(root + '/base'), head = await load(root);
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json, cutoff = new Date().toISOString();
const run = (m, facts) => { const s = m.S.buildStatements(facts, m.fm, {cutoff}); const p = m.P.buildPart1(s, m.p1); const d = m.B.durability(s.lines, p, m.v4);
  const a = p.metrics.find(x => x.id === 'roic').annual;
  const fyCount = ['revenue', 'net_income', 'operating_income', 'operating_cash_flow', 'capex'].map(k => s.lines[k].series.filter(f => f.available && f.period.type === 'FY').map(f => f.period.end).join(',')).join(';');
  return {roic: a.map(f => f.available ? Math.round(f.value * 10) / 10 : 'na').join(' '), why: a.filter(f => !f.available).map(f => f.reason).join(' / '), avg: d.checks.roic.average_percent ?? '-', check: d.checks.roic.available ? (d.checks.roic.pass ? 'pass' : 'fail') : 'n/a', state: d.state, fyCount}; };
for (const {ticker} of JSON.parse(fs.readFileSync(root + '/config/coverage.json')).companies) {
  const r = resolveCompany(tickers, ticker); if (!r.available) continue;
  await new Promise(s => setTimeout(s, 300));
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  const a = run(base, facts), b = run(head, facts);
  console.log(`ROW|${ticker}|${a.roic}|${a.avg}|${a.check}|${a.state}|${b.roic}|${b.avg}|${b.check}|${b.state}|${a.fyCount === b.fyCount ? 'fy same' : 'FY CHANGED'}|${b.why}`);
}
