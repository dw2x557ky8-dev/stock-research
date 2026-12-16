#!/usr/bin/env node
// TEMPORARY (FC-1 real-data check): for each tracked company, fetch company facts and the filing layouts
// FC-1 needs, then print each rebuilt line before and after. Remove before merging.
import fs from 'node:fs';
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany, filingLayout} from '../sources/edgar.mjs';
import {layoutNeeds} from '../lib/filing-calc.mjs';
import {buildStatements} from '../lib/statements.mjs';
const ua = process.env.SEC_USER_AGENT, cutoff = new Date().toISOString();
const fm = JSON.parse(fs.readFileSync('config/concepts.json'));
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json, out = [];
fs.mkdirSync('layouts', {recursive: true});
for (const {ticker} of JSON.parse(fs.readFileSync('config/coverage.json')).companies) {
  const r = resolveCompany(tickers, ticker), cf = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  const needs = layoutNeeds(cf, fm, {cutoff}), layouts = [], errors = [];
  for (const n of needs) {
    try { const l = await filingLayout(r.cik, n, {userAgent: ua}); fs.writeFileSync(`layouts/${n.accession}.json`, JSON.stringify(l)); layouts.push({...l, lines: n.lines}); }
    catch (e) { errors.push(`${n.accession}: ${e.message}`); }
  }
  const a = buildStatements(cf, fm, {cutoff}), b = buildStatements(cf, fm, {cutoff, layouts});
  out.push(`== ${ticker}: ${needs.length} filings needed, ${layouts.length} layouts read (${layouts.filter(l => !l.statements.length).length} without statement roles, ${layouts.filter(l => !l.calc.length).length} without calc)${errors.length ? ' ERRORS ' + errors.join('; ') : ''}`);
  for (const line of ['operating_income', 'pretax_income', 'debt_noncurrent']) {
    const v = x => { const f = x.lines[line].ttm ?? x.lines[line].latest; return f?.available ? `${f.value} (${f.period?.end})` : 'blank'; };
    const fys = b.lines[line].series.filter(f => f.available && f.calculation?.method === 'FC-1' && ['FY', 'I'].includes(f.period.type)).slice(-6).map(f => `${f.period.end}=${f.value}`);
    if (v(a) !== v(b) || fys.length) out.push(`  ${line}: ${v(a)} -> ${v(b)}${fys.length ? ' | rebuilt: ' + fys.join(' ') : ''}`);
  }
  for (const k of b.checks.filter(k => k.id.startsWith('rebuild:'))) out.push(`  ${k.id}: ${k.detail}`);
}
fs.mkdirSync('tmp', {recursive: true});
fs.writeFileSync('tmp/fc-check.txt', out.join('\n') + '\n');
console.log(out.join('\n'));
