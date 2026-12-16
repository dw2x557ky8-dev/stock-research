// Temporary: ROIC per fiscal year for every tracked company, with the reason for each gap, plus
// the raw companyfacts of a few companies for offline checks.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, submissionsUrl, resolveCompany} from '../sources/edgar.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {buildPart1} from '../lib/part1.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const read = p => JSON.parse(fs.readFileSync(new URL(p, import.meta.url)));
const fm = read('../config/concepts.json'), p1c = read('../config/part1.json');
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json, cutoff = new Date().toISOString();
fs.mkdirSync('tmp', {recursive: true});
const out = {};
for (const {ticker} of read('../config/coverage.json').companies) {
  const r = resolveCompany(tickers, ticker); if (!r.available) continue;
  await new Promise(s => setTimeout(s, 300));
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  if (['TJX', 'AAPL', 'ULTA', 'LEN', 'DHI', 'AMZN', 'ORCL', 'BRK-B'].includes(ticker)) {
    fs.writeFileSync(`tmp/${ticker}-facts.json`, JSON.stringify(facts));
    await new Promise(s => setTimeout(s, 300));
    fs.writeFileSync(`tmp/${ticker}-subs.json`, JSON.stringify((await getJson(submissionsUrl(r.cik), {userAgent: ua})).json));
  }
  const s = buildStatements(facts, fm, {cutoff}), p = buildPart1(s, p1c);
  out[ticker] = p.metrics.find(x => x.id === 'roic').annual.map(f => ({end: f.period?.end, value: f.available ? f.value : null, reason: f.available ? undefined : f.reason}));
}
fs.writeFileSync('tmp/roic-audit.json', JSON.stringify(out, null, 1));
