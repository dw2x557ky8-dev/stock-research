#!/usr/bin/env node
// TEMPORARY (taxonomy trial, stage 0): download SEC company facts, submissions and the XBRL linkbases
// (_cal, _pre, _def, _lab) of recent 10-K and 10-Q filings for the tracked companies, into tmp/tx/.
// Remove before any pull request.  Env: SEC_USER_AGENT.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, submissionsUrl, resolveCompany} from '../sources/edgar.mjs';

const ua = String(process.env.SEC_USER_AGENT ?? '').replace(/\s+/g, ' ').trim();
const out = 'tmp/tx';
const pause = ms => new Promise(r => setTimeout(r, ms));
async function getText(url) {
  await pause(160);
  const r = await fetch(url, {headers: {'user-agent': ua}});
  if (!r.ok) throw Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}
const coverage = JSON.parse(fs.readFileSync('config/coverage.json')).companies.map(c => c.ticker);
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
const log = [];
for (const t of coverage) {
  const r = resolveCompany(tickers, t);
  if (!r.available) { log.push(`${t}: ${r.reason}`); continue; }
  const dir = `${out}/${t}`;
  fs.mkdirSync(dir, {recursive: true});
  const facts = await getText(companyFactsUrl(r.cik));
  fs.writeFileSync(`${dir}/companyfacts.json`, facts);
  const sub = (await getJson(submissionsUrl(r.cik), {userAgent: ua})).json;
  fs.writeFileSync(`${dir}/submissions.json`, JSON.stringify(sub));
  const f = sub.filings.recent, picks = [];
  let k = 0, q = 0;
  for (let i = 0; i < f.form.length; i++) {
    if (f.form[i] === '10-K' && k < 6) { picks.push(i); k++; }
    else if (f.form[i] === '10-Q' && q < 4) { picks.push(i); q++; }
  }
  const filings = [];
  for (const i of picks) {
    const accn = f.accessionNumber[i], base = `https://www.sec.gov/Archives/edgar/data/${Number(r.cik)}/${accn.replace(/-/g, '')}`;
    const rec = {accn, form: f.form[i], filed: f.filingDate[i], report: f.reportDate[i], primary: f.primaryDocument[i], files: []};
    try {
      const idx = JSON.parse(await getText(`${base}/index.json`));
      for (const it of idx.directory.item) {
        if (!(/_(cal|pre|def|lab)\.xml$/.test(it.name) || /^[^_]+\.xsd$/.test(it.name) || it.name === 'FilingSummary.xml') && !(/_htm\.xml$/.test(it.name) && rec.form === '10-K' && i === picks.find(j => f.form[j] === '10-K'))) continue;
        fs.writeFileSync(`${dir}/${accn}__${it.name}`, await getText(`${base}/${it.name}`));
        rec.files.push(it.name);
      }
    } catch (e) { rec.error = e.message; }
    filings.push(rec);
  }
  fs.writeFileSync(`${dir}/filings.json`, JSON.stringify({cik: r.cik, name: r.name, filings}, null, 1));
  log.push(`${t}: ${filings.length} filings, ${filings.reduce((a, x) => a + x.files.length, 0)} files${filings.some(x => x.error) ? ' (errors: ' + filings.filter(x => x.error).map(x => x.error).join('; ') + ')' : ''}`);
}
fs.writeFileSync(`${out}/log.txt`, log.join('\n') + '\n');
console.log(log.join('\n'));
