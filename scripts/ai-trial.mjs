// TEMPORARY (model trial, thread "Choose best-value model for AI summaries"): runs the AI-2 summary
// for a few companies on other models, with the same prompt, schema and checks. Remove before any PR.
import fs from 'node:fs';
import {getJson, TICKERS_URL, submissionsUrl, resolveCompany, annualReportHtml} from '../sources/edgar.mjs';
import {htmlToBlocks, extractItem} from '../lib/business.mjs';
import {summarize, runClaude} from '../lib/summary.mjs';

const ua = process.env.SEC_USER_AGENT, tickers = (process.env.TICKERS ?? 'AAPL,MSFT,GOOG,BRK-B,MP').split(','), models = (process.env.MODELS ?? 'claude-sonnet-5-5,claude-haiku-5-5').split(',');
const all = await getJson(TICKERS_URL, {userAgent: ua});
const out = {};
for (const t of tickers) {
  const c = resolveCompany(all.json, t);
  const sub = await getJson(submissionsUrl(c.cik), {userAgent: ua});
  const annual = await annualReportHtml(c.cik, sub.json, {userAgent: ua});
  const prior = await annualReportHtml(c.cik, sub.json, {userAgent: ua, which: 1});
  const b = htmlToBlocks(annual.html), pb = prior.available ? htmlToBlocks(prior.html) : [];
  const input = {name: c.name, item1: extractItem(b, '1', {maxWords: Infinity}), item1a: extractItem(b, '1A', {maxWords: Infinity}),
    prior1: prior.available ? extractItem(pb, '1', {maxWords: Infinity}) : prior, prior1a: prior.available ? extractItem(pb, '1A', {maxWords: Infinity}) : prior, source: annual.source, priorSource: prior.source};
  out[t] = {};
  for (const m of models) {
    const t0 = Date.now();
    const r = summarize(input, {run: a => runClaude({...a, model: m})});
    out[t][m] = {...r, wall_ms: Date.now() - t0};
    console.error(`${t} ${m}: ${r.available ? 'ok' : r.reason} ${JSON.stringify(r.usage ?? {})} dropped ${r.removed?.length ?? 0}`);
  }
}
fs.mkdirSync('tmp/ai-trial', {recursive: true});
fs.writeFileSync(`tmp/ai-trial/${process.env.OUT ?? 'results'}.json`, JSON.stringify(out, null, 1));
