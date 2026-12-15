// Temporary: write real AI summaries (AI-2) for a few tickers to tmp/ai/ for review before any PR.
import fs from 'node:fs';
import {getJson, TICKERS_URL, submissionsUrl, resolveCompany, annualReportHtml} from '../sources/edgar.mjs';
import {htmlToBlocks, extractItem} from '../lib/business.mjs';
import {summarize} from '../lib/summary.mjs';
const ua = process.env.SEC_USER_AGENT;
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
fs.mkdirSync('tmp/ai', {recursive: true});
for (const t of process.argv.slice(2)) {
  const r = resolveCompany(tickers, t);
  const sub = (await getJson(submissionsUrl(r.cik), {userAgent: ua})).json;
  const cur = await annualReportHtml(r.cik, sub, {userAgent: ua}), pri = await annualReportHtml(r.cik, sub, {userAgent: ua, which: 1});
  const x = h => { const b = htmlToBlocks(h.html); return [extractItem(b, '1', {maxWords: Infinity}), extractItem(b, '1A', {maxWords: Infinity})]; };
  const [i1, i1a] = x(cur), [p1, p1a] = pri.available ? x(pri) : [pri, pri];
  const t0 = Date.now();
  const out = summarize({name: r.name, item1: i1, item1a: i1a, prior1: p1, prior1a: p1a, source: cur.source, priorSource: pri.source});
  out.seconds = Math.round((Date.now() - t0) / 1000);
  fs.writeFileSync(`tmp/ai/${t}.json`, JSON.stringify(out, null, 1));
  console.log(`${t}: ${out.available ? 'written' : 'failed: ' + out.reason} ${JSON.stringify(out.usage ?? {})} ${out.seconds}s, dropped ${out.removed?.length ?? 0}`);
}
