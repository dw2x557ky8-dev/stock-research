// Temporary: report what the AI summary would be given for a few tickers (no Claude call).
import {getJson, TICKERS_URL, submissionsUrl, resolveCompany, annualReportHtml} from '../sources/edgar.mjs';
import {htmlToBlocks, extractItem} from '../lib/business.mjs';
import {prepare, promptFor, SYSTEM} from '../lib/summary.mjs';
const ua = process.env.SEC_USER_AGENT;
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
for (const t of process.argv.slice(2)) {
  const r = resolveCompany(tickers, t);
  const sub = (await getJson(submissionsUrl(r.cik), {userAgent: ua})).json;
  { const rc = sub.filings.recent; const idx = rc.form.map((f, i) => /10-K/.test(f) ? `${f} ${rc.filingDate[i]} ${rc.primaryDocument[i]}` : '').filter(Boolean); console.log(`${t} recent ${rc.form.length} from ${rc.filingDate.at(-1)}; 10-K rows: ${idx.join(' | ')}; files ${JSON.stringify(sub.filings.files)}`); }
  const cur = await annualReportHtml(r.cik, sub, {userAgent: ua}), pri = await annualReportHtml(r.cik, sub, {userAgent: ua, which: 1});
  const x = h => { const b = htmlToBlocks(h.html); return [extractItem(b, '1', {maxWords: Infinity}), extractItem(b, '1A', {maxWords: Infinity})]; };
  const [i1, i1a] = cur.available ? x(cur) : [cur, cur], [p1, p1a] = pri.available ? x(pri) : [pri, pri];
  const prep = prepare({business: i1.paragraphs ?? [], risks: i1a.paragraphs ?? [], priorBusiness: p1.paragraphs ?? [], priorRisks: p1a.paragraphs ?? []});
  const prompt = promptFor(r.name, prep), v = [...prep.paras.values()];
  console.log(`${t}: 10-K ${cur.source?.filed} vs ${pri.source?.filed ?? pri.reason} | Item1 ${i1.available ? i1.paragraphs.length + 'p ' + i1.words_in_item + 'w' : i1.reason} | 1A ${i1a.available ? i1a.paragraphs.length + 'p ' + i1a.words_in_item + 'w' : i1a.reason} | prior ${p1.available ? 'ok' : p1.reason} / ${p1a.available ? 'ok' : p1a.reason} | NEW ${v.filter(p => p.new).length} X ${v.filter(p => p.removed).length} | prompt ~${Math.round((prompt.length + SYSTEM.length) / 4)} tokens`);
  for (const [id, p] of prep.paras) if (p.new || p.removed) console.log(`   ${id}${p.new ? ' NEW' : ''} ${p.text.slice(0, 150)}`);
}
