// SEC EDGAR: ticker lookup, company submissions (name, SIC) and XBRL company facts.
// Fair access (sec.gov/os/accessing-edgar-data): at most 10 requests a second, and a User-Agent that
// names the requester with a contact address. It comes from the SEC_USER_AGENT secret, never code.
import {createHash} from 'node:crypto';
import {calculationArcs, statementRoles} from '../lib/linkbase.mjs';

const MIN_GAP_MS = 150;   // under 7 requests a second, well inside the limit
let last = 0;
const pause = ms => new Promise(r => setTimeout(r, ms));

export const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
export const submissionsUrl = cik => `https://data.sec.gov/submissions/CIK${cik}.json`;
export const companyFactsUrl = cik => `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`;

// GET a JSON file and keep what provenance needs: bytes, SHA-256, URL and time.
export async function getJson(url, {userAgent, fetch = globalThis.fetch, now = () => new Date()} = {}) {
  // A secret pasted on two lines (name, then email) would be an invalid header: join it into one.
  userAgent = String(userAgent ?? '').replace(/\s+/g, ' ').trim();
  if (!userAgent || !/@/.test(userAgent)) throw Error('SEC_USER_AGENT must name you and a contact email (SEC fair access policy)');
  const wait = last + MIN_GAP_MS - Date.now();
  if (wait > 0) await pause(wait);
  last = Date.now();
  const r = await fetch(url, {headers: {'user-agent': userAgent, accept: 'application/json'}});
  if (!r.ok) throw Error(`SEC answered ${r.status} for ${url}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  return {json: JSON.parse(bytes), artifact: {url, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, retrieved_at: now().toISOString()}};
}

// Tickers are written with a dash for share classes (BRK-B); accept BRK.B and brk/b too.
export const normalizeTicker = t => String(t ?? '').trim().toUpperCase().replace(/[./]/g, '-');

// Resolve a ticker or a company name against company_tickers.json.
// Returns {available:true, cik, ticker, name} or {available:false, reason, suggestions?}.
export function resolveCompany(tickers, query) {
  const rows = Object.values(tickers ?? {});
  const q = normalizeTicker(query);
  if (!q) return {available: false, reason: 'Type a ticker or a company name'};
  const hit = rows.find(r => normalizeTicker(r.ticker) === q);
  if (hit) return {available: true, cik: String(hit.cik_str).padStart(10, '0'), ticker: normalizeTicker(hit.ticker), name: hit.title};
  const words = q.toLowerCase().split(/\s+/);
  const named = rows.filter(r => words.every(w => r.title.toLowerCase().includes(w))).slice(0, 5);
  if (named.length === 1) return {available: true, cik: String(named[0].cik_str).padStart(10, '0'), ticker: normalizeTicker(named[0].ticker), name: named[0].title};
  return {available: false, reason: named.length ? 'More than one company matches' : `No SEC-registered company with ticker or name "${query}"`,
    ...(named.length ? {suggestions: named.map(r => ({ticker: normalizeTicker(r.ticker), name: r.title}))} : {})};
}

// Company profile from the submissions file.
export function profileOf(submissions, artifact) {
  return {cik: String(submissions.cik).padStart(10, '0'), name: submissions.name, tickers: submissions.tickers ?? [], exchanges: submissions.exchanges ?? [],
    sic: submissions.sic ? Number(submissions.sic) : undefined, sic_description: submissions.sicDescription, fiscal_year_end: submissions.fiscalYearEnd,
    addresses: submissions.addresses, phone: submissions.phone, website: submissions.website,
    source: {publisher: 'SEC', kind: 'submissions', ...artifact}};
}

// Cover-page share counts per class from a filing's XBRL instance. SEC company facts leave out
// values reported by class (Alphabet, Berkshire), so the latest 10-Q or 10-K is read directly:
// its inline XBRL has an extracted instance at <primary document>_htm.xml.
export function latestPeriodicFiling(submissions) {
  const r = submissions?.filings?.recent;
  if (!r) return undefined;
  for (let i = 0; i < r.form.length; i++)
    if (/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(r.form[i]) && r.primaryDocument[i]?.endsWith('.htm'))
      return {form: r.form[i], accession: r.accessionNumber[i], filed: r.filingDate[i], primary: r.primaryDocument[i]};
  return undefined;
}
export function instanceUrl(cik, filing) {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replaceAll('-', '')}/${filing.primary.replace(/\.htm$/, '_htm.xml')}`;
}

// Parse dei:EntityCommonStockSharesOutstanding from an XBRL instance: one value per share class
// (by StatementClassOfStockAxis member), or a single undimensioned value.
export function parseCoverShares(xml) {
  const contexts = new Map();
  for (const m of xml.matchAll(/<(?:xbrli:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g)) {
    const members = [...m[2].matchAll(/<xbrldi:explicitMember[^>]*dimension="([^"]+)"[^>]*>\s*([^<\s]+)\s*<\/xbrldi:explicitMember>/g)].map(x => ({dimension: x[1], member: x[2]}));
    const date = m[2].match(/<(?:xbrli:)?instant>\s*([\d-]+)\s*</)?.[1];
    contexts.set(m[1], {members, date});
  }
  const classes = [];
  for (const m of xml.matchAll(/<dei:EntityCommonStockSharesOutstanding\b([^>]*)>\s*([\d.]+)\s*<\/dei:EntityCommonStockSharesOutstanding>/g)) {
    const ctx = contexts.get(m[1].match(/contextRef="([^"]+)"/)?.[1]);
    if (!ctx) continue;
    const other = ctx.members.filter(x => !/StatementClassOfStockAxis$/.test(x.dimension));
    if (other.length) continue;   // e.g. a legal-entity axis: not the registrant's own count
    const cls = ctx.members.find(x => /StatementClassOfStockAxis$/.test(x.dimension));
    classes.push({member: cls?.member ?? 'total', value: Number(m[2]), date: ctx.date});
  }
  return classes;
}

export async function coverShares(cik, submissions, {userAgent, fetch = globalThis.fetch, now = () => new Date()} = {}) {
  const filing = latestPeriodicFiling(submissions);
  if (!filing) return {available: false, reason: 'No 10-Q or 10-K with inline XBRL found'};
  const url = instanceUrl(cik, filing);
  const wait = last + MIN_GAP_MS - Date.now();
  if (wait > 0) await pause(wait);
  last = Date.now();
  userAgent = String(userAgent ?? '').replace(/\s+/g, ' ').trim();
  const r = await fetch(url, {headers: {'user-agent': userAgent}});
  if (!r.ok) return {available: false, reason: `SEC answered ${r.status} for the XBRL instance of ${filing.accession}`};
  const bytes = Buffer.from(await r.arrayBuffer());
  const classes = parseCoverShares(bytes.toString('utf8'));
  if (!classes.length) return {available: false, reason: `No cover-page share count in ${filing.form} ${filing.accession}`};
  return {available: true, classes, source: {publisher: 'SEC', kind: 'xbrl-instance', concept: 'dei:EntityCommonStockSharesOutstanding', form: filing.form, accession: filing.accession, filed: filing.filed, url,
    artifact_sha256: createHash('sha256').update(bytes).digest('hex'), retrieved_at: now().toISOString()}};
}


// The latest annual report (10-K; 10-K/A only when no original is listed) and its main document.
// The registrant's 10-Ks, newest first (a 10-K/A only stands in for a year with no original).
// `page` is one of the older filing lists the submissions file points to (filings.files); it has
// the same columns as filings.recent.
export function annualReports(submissions, page) {
  const r = page ?? submissions?.filings?.recent;
  if (!r?.form) return [];
  const out = [], amended = [];
  for (let i = 0; i < r.form.length; i++) {
    const f = {form: r.form[i], accession: r.accessionNumber[i], filed: r.filingDate[i], period: r.reportDate[i], primary: r.primaryDocument[i]};
    if (!/\.html?$/i.test(f.primary ?? '')) continue;
    if (f.form === '10-K') out.push(f);
    else if (f.form === '10-K/A') amended.push(f);
  }
  for (const a of amended) if (!out.some(f => f.period === a.period)) out.push(a);
  return out.sort((x, y) => (y.filed > x.filed) - (y.filed < x.filed));
}
export const latestAnnualReport = submissions => annualReports(submissions)[0];
export const documentUrl = (cik, filing) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replaceAll('-', '')}/${filing.primary}`;

// Fetch a 10-K's main HTML document, with its provenance. which = 0 for the latest 10-K, 1 for
// the one before it. Frequent filers (banks issuing notes) push older 10-Ks out of the recent
// list, so the first older page of the filing history is read when needed.
export async function annualReportHtml(cik, submissions, {userAgent, fetch = globalThis.fetch, now = () => new Date(), which = 0} = {}) {
  let list = annualReports(submissions);
  // Older pages cover date ranges (filingFrom to filingTo). Read only the pages from 9 to 15 months
  // before the latest 10-K for each earlier year wanted, at most 4.
  const day = 864e5, base = Date.parse(list[0]?.filed ?? now().toISOString());
  const pages = (submissions?.filings?.files ?? []).filter(f => /^CIK\d+-submissions-\d+\.json$/.test(f?.name ?? '') &&
    Date.parse(f.filingTo) >= base - (which * 365 + 90) * day && Date.parse(f.filingFrom) <= base - (which * 365 - 90) * day);
  for (const f of pages.slice(0, 4)) {
    if (list[which]) break;
    const page = await getJson(`https://data.sec.gov/submissions/${f.name}`, {userAgent, fetch, now});
    list = [...list, ...annualReports(submissions, page.json).filter(x => !list.some(y => y.accession === x.accession))];
  }
  const filing = list[which];
  if (!filing) return {available: false, reason: which ? 'No earlier 10-K among this registrant\'s recent SEC filings' : 'No 10-K among this registrant\'s recent SEC filings (foreign companies file a 20-F or 40-F instead)'};
  const url = documentUrl(cik, filing);
  const wait = last + MIN_GAP_MS - Date.now();
  if (wait > 0) await pause(wait);
  last = Date.now();
  const r = await fetch(url, {headers: {'user-agent': String(userAgent ?? '').replace(/\s+/g, ' ').trim()}});
  if (!r.ok) return {available: false, reason: `SEC answered ${r.status} for the 10-K document`};
  const bytes = Buffer.from(await r.arrayBuffer());
  return {available: true, html: bytes.toString('utf8'), source: {publisher: 'SEC', kind: '10-K', section: 'Item 1. Business', form: filing.form, accession: filing.accession, filed: filing.filed, period_end: filing.period, url,
    artifact_sha256: createHash('sha256').update(bytes).digest('hex'), retrieved_at: now().toISOString()}};
}

// FC-1: a periodic filing's layout, for rebuilding figures it does not tag. The filing's folder holds
// FilingSummary.xml (which reports are the face statements) and its calculation linkbase (how lines add
// up), either as <name>_cal.xml or, in newer filings, embedded in the extension schema (.xsd). Only the
// statement roles and calculation arcs are kept; each file read is recorded with its SHA-256.
export async function filingLayout(cik, filing, {userAgent, fetch = globalThis.fetch, now = () => new Date()} = {}) {
  userAgent = String(userAgent ?? '').replace(/\s+/g, ' ').trim();
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replaceAll('-', '')}`;
  const get = async name => {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await pause(wait);
    last = Date.now();
    const r = await fetch(`${base}/${name}`, {headers: {'user-agent': userAgent}});
    if (!r.ok) throw Error(`SEC answered ${r.status} for ${base}/${name}`);
    const bytes = Buffer.from(await r.arrayBuffer());
    files.push({name, sha256: createHash('sha256').update(bytes).digest('hex')});
    return bytes.toString('utf8');
  };
  const files = [];
  const names = JSON.parse(await get('index.json')).directory.item.map(i => i.name);
  const linkbases = names.filter(n => /_cal\.xml$/.test(n));
  const sources = linkbases.length ? linkbases : names.filter(n => /\.xsd$/.test(n));
  const statements = names.includes('FilingSummary.xml') ? statementRoles(await get('FilingSummary.xml')) : [];
  const calc = [];
  for (const n of sources) calc.push(...calculationArcs(await get(n)));
  return {format: 'filing-layout/1', accession: filing.accession, form: filing.form, filed: filing.filed, url: `${base}/`,
    statements, calc, files, retrieved_at: now().toISOString()};
}
