// Temporary: list the SEC sources behind each field for a few tickers (rules report). Remove after.
import fs from 'node:fs';
import {getJson, TICKERS_URL, submissionsUrl, companyFactsUrl, resolveCompany, profileOf, coverShares, latestAnnualReport, documentUrl} from '../sources/edgar.mjs';
import {buildStatements} from '../lib/statements.mjs';
import {buildPart1} from '../lib/part1.mjs';
import {ownerEarnings} from '../lib/buffett.mjs';
const cfg = f => JSON.parse(fs.readFileSync(new URL(`../config/${f}`, import.meta.url)));
const fm = cfg('concepts.json'), p1 = cfg('part1.json'), val4 = cfg('val4.json');
const ua = process.env.SEC_USER_AGENT;
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
const srcs = (x, out = new Map()) => {
  if (!x || typeof x !== 'object') return out;
  if (x.accession && x.concept) out.set(`${x.concept}|${x.accession}`, {concept: x.concept, form: x.form, accn: x.accession, filed: x.filed, fy: x.fy, fp: x.fp, url: x.url});
  for (const v of Object.values(x)) if (v && typeof v === 'object') srcs(v, out);
  return out;
};
const brief = f => f ? {available: f.available, value: f.value, period: f.period, reason: f.reason, formula: f.calculation?.formula, sources: [...srcs(f).values()]} : undefined;
const out = {};
for (const t of process.argv.slice(2)) {
  const r = resolveCompany(tickers, t);
  const sub = (await getJson(submissionsUrl(r.cik), {userAgent: ua})).json;
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  const prof = profileOf(sub, {});
  const cover = await coverShares(r.cik, sub, {userAgent: ua});
  const ar = latestAnnualReport(sub);
  const s = buildStatements(facts, fm, {cutoff: new Date().toISOString()});
  const L = s.lines;
  const lines = {};
  for (const [k, l] of Object.entries(L)) {
    const head = l.ttm ?? l.latest, b = brief(head);
    if (l.ttm?.available && l.ttm.period?.type === 'TTM' && l.ttm.calculation) {
      const qs = l.series.filter(f => f.available && f.period.type === 'Q' && f.period.start >= l.ttm.period.start && f.period.end <= l.ttm.period.end);
      b.sources = [...srcs(qs).values()];
      b.quarters = qs.map(f => ({end: f.period.end, value: f.value, concept: f.source?.concept, accn: f.source?.accession, formula: f.calculation?.formula}));
    }
    lines[k] = b;
  }
  const part1 = buildPart1(s, p1);
  const metric = id => part1.metrics.find(m => m.id === id);
  const roic = metric('roic').annual.map(a => ({value: a.value, period: a.period, reason: a.reason, inputs: a.inputs?.map(i => ({name: i.name, value: i.value, period: i.period, formula: i.source?.derived?.formula,
    parts: JSON.stringify(i.source ?? {}).length < 6000 ? i.source : undefined}))}));
  // raw lease/debt rows around year ends for diagnosis
  const raw = {};
  for (const k of ['debt_current', 'commercial_paper', 'debt_noncurrent', 'debt_total', 'lease_current', 'lease_noncurrent', 'lease_total', 'equity', 'cash'])
    raw[k] = L[k].series.filter(f => f.available && f.period.end >= '2020-01-01').map(f => [f.period.end, f.value, f.source?.concept, f.source?.form]);
  const fyEnds = L.revenue.series.filter(f => f.available && f.period.type === 'FY').map(f => f.period.end).slice(-7);
  const leaseTags = Object.keys(facts.facts['us-gaap'] ?? {}).filter(n => /Lease.*Liabilit|Debt|Borrowing/i.test(n));
  const fy26 = {};
  if (r.ticker === 'TJX') for (const [n, c] of Object.entries(facts.facts['us-gaap'])) for (const x of c.units?.USD ?? []) if (x.form === '10-K' && x.accn === ar.accession && x.start && x.end === '2026-01-31' && x.start === '2025-02-02') fy26[n] = x.val;
  out[r.ticker] = {fy26,cik: r.cik, name: r.name, sic: prof.sic, sic_description: prof.sic_description, submissions: submissionsUrl(r.cik), companyfacts: companyFactsUrl(r.cik),
    annual_report: ar && {form: ar.form, accn: ar.accession, filed: ar.filed, period: ar.period, url: documentUrl(r.cik, ar)},
    cover: cover.available ? {classes: cover.classes, source: cover.source} : cover, lines, checks: s.checks,
    roic_avg: brief(metric('roic').average), roe_avg: brief(metric('roe').average), roic, fyEnds, raw, leaseTags,
    owner_earnings: brief(ownerEarnings(L, val4))};
}
console.log('BEGIN-JSON');
console.log(JSON.stringify(out));
console.log('END-JSON');
