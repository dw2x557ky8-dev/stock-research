#!/usr/bin/env node
// Nightly S&P 500 batch (VAL-3): index and Fama-French sector P/E from the SPY holdings, SEC company
// facts and Finnhub quotes, and the typical return offered (VAL-5) for the company pages. Writes <out>/sp500-latest.json and adds tonight's row to <out>/sp500-history.json
// (pass --history with last night's file to keep the series).
//
//   node scripts/sp500.mjs --out sp500 [--history sp500-history.json]
// Env: SEC_USER_AGENT, FINNHUB_API_KEY.
import fs from 'node:fs';
import path from 'node:path';
import {getJson, TICKERS_URL, submissionsUrl, companyFactsUrl} from '../sources/edgar.mjs';
import {getQuote} from '../sources/finnhub.mjs';
import {getSpyHoldings} from '../sources/ssga.mjs';
import {loadSectorMap} from '../lib/sector-map.mjs';
import {buildSp500, recordsFromStatements, fairValueRecord, historyRow} from '../lib/sp500.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {loadLongRun} from '../lib/longrun.mjs';

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const out = path.resolve(opt('--out') ?? 'sp500');
const env = process.env;
const log = (...m) => console.error(...m);
const pause = ms => new Promise(r => setTimeout(r, ms));
const sec = url => getJson(url, {userAgent: env.SEC_USER_AGENT});


async function main() {
  const started = new Date().toISOString(), today = started.slice(0, 10);
  const sectors = loadSectorMap(root), shareClasses = JSON.parse(fs.readFileSync(path.join(root, 'config/share-classes.json'), 'utf8'));
  const holdings = await getSpyHoldings();
  log(`SPY holdings as of ${holdings.as_of}: ${holdings.holdings.length} members, ${holdings.weight_total}% of the fund`);
  const tickers = await sec(TICKERS_URL);

  // Members' SIC codes and quarterly figures: SEC submissions and company facts, one pair per company.
  const fm = JSON.parse(fs.readFileSync(path.join(root, 'config/concepts.json'), 'utf8'));
  const val5 = JSON.parse(fs.readFileSync(path.join(root, 'config/val5.json'), 'utf8')), longRun = loadLongRun(root, val5.long_run, new Date(started).getUTCFullYear());
  const byTicker = new Map(Object.values(tickers.json).map(t => [String(t.ticker).toUpperCase().replace(/[./]/g, '-'), String(t.cik_str).padStart(10, '0')]));
  const profiles = new Map(), quotes = new Map(), companies = new Map(), factSources = [];
  for (const cik of new Set(holdings.holdings.map(h => byTicker.get(h.ticker)).filter(Boolean))) {
    try { const s = (await sec(submissionsUrl(cik))).json; profiles.set(cik, {sic: s.sic ? Number(s.sic) : undefined, name: s.name}); }
    catch (e) { log(`submissions ${cik}: ${e.message}`); }
    try {
      const f = await sec(companyFactsUrl(cik));
      const st = buildStatements(f.json, fm, {cutoff: started, artifact: f.artifact}), ticker = holdings.holdings.find(h => byTicker.get(h.ticker) === cik).ticker;
      companies.set(cik, {...recordsFromStatements(st), fair_value: fairValueRecord(st, {ticker, shareClasses, cfg: val5})});
      factSources.push({cik, url: f.artifact.url, sha256: f.artifact.sha256, retrieved_at: f.artifact.retrieved_at});
    } catch (e) { log(`company facts ${cik}: ${e.message}`); }
  }
  log(`SEC: ${profiles.size} profiles, ${companies.size} company facts`);
  for (const h of holdings.holdings) {
    let q;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { q = await getQuote(h.ticker, {apiKey: env.FINNHUB_API_KEY}); } catch (e) { q = {available: false, reason: e.message}; }
      if (!/ 429 /.test(q.reason ?? '')) break;
      await pause(20000);
    }
    quotes.set(h.ticker, q);
    await pause(1050);   // free tier: 60 calls a minute
  }

  const s = buildSp500({holdings, tickers: tickers.json, companies, quotes, profiles, sectors, shareClasses, today, fairValue: {cfg: val5, longRun}});
  const result = {schema: 'sp500-pe/1', generated_at: new Date().toISOString(), started_at: started, ...s,
    sources: {holdings: {publisher: 'State Street (SPDR S&P 500 ETF Trust holdings)', as_of: holdings.as_of, ...holdings.artifact},
      company_facts: {publisher: 'SEC', concepts: fm.version, files: factSources}, tickers: {publisher: 'SEC', ...tickers.artifact},
      prices: {publisher: 'Finnhub', kind: 'quote', note: 'latest price per member at the time of the batch'},
      sic: {publisher: 'SEC', kind: 'submissions', note: 'one file per member'},
      sectors: {method: sectors.version, classification: sectors.classification}}};
  fs.mkdirSync(out, {recursive: true});
  fs.writeFileSync(path.join(out, 'sp500-latest.json'), JSON.stringify(result) + '\n');

  const histFile = opt('--history');
  let history = {schema: 'sp500-pe-history/1', method: s.method, rows: []};
  if (histFile && fs.existsSync(histFile)) history = JSON.parse(fs.readFileSync(histFile, 'utf8'));
  const row = historyRow(s);
  history.rows = [...history.rows.filter(r => r.date !== row.date), row].sort((a, b) => a.date.localeCompare(b.date));
  history.updated_at = result.generated_at;
  fs.writeFileSync(path.join(out, 'sp500-history.json'), JSON.stringify(history) + '\n');

  const ix = s.index;
  log(`S&P 500 P/E ${ix.available ? ix.value : ix.reason} (prices ${s.price_date}, ${ix.coverage.members}/${ix.coverage.members_total} members, ${ix.coverage.share_of_weight_pct}% of weight, ${ix.coverage.losses} with losses)`);
  for (const x of s.sectors) log(`  ${x.code.padEnd(6)} ${x.available ? x.value : x.reason} (${x.coverage.members}/${x.coverage.members_total}, ${x.coverage.share_of_weight_pct}%)`);
  const ty = s.typical_return;
  log(`Typical return offered ${ty.available ? `${ty.value}%` : ty.reason} (${ty.coverage?.companies ?? 0} of ${ty.coverage?.companies_total ?? 0} companies outside finance)`);
  log(`Left out (${s.excluded.length}):`); for (const x of s.excluded.slice(0, 40)) log(`  ${x.ticker} ${x.weight}% ${x.reason}`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `**S&P 500 P/E** ${ix.available ? ix.value : ix.reason}, ${ix.coverage.share_of_weight_pct}% of weight covered, holdings ${holdings.as_of}, prices ${s.price_date}\n`);
  if (!ix.available) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
