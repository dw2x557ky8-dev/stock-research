// SEC EDGAR: ticker lookup, company submissions (name, SIC) and XBRL company facts.
// Fair access (sec.gov/os/accessing-edgar-data): at most 10 requests a second, and a User-Agent that
// names the requester with a contact address. It comes from the SEC_USER_AGENT secret, never code.
import {createHash} from 'node:crypto';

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
    source: {publisher: 'SEC', kind: 'submissions', ...artifact}};
}

// SIC code -> SM-1 sector, with a per-company override from config/coverage.json.
export function sectorOf(profile, sectors, override) {
  if (override?.sector) return {id: override.sector, basis: 'override', why: override.why, rule_version: sectors.version};
  if (!profile.sic) return {available: false, reason: 'No SIC code on file'};
  const hit = sectors.sic.find(([from, to]) => profile.sic >= from && profile.sic <= to);
  return hit ? {id: hit[2], basis: 'sic', sic: profile.sic, rule_version: sectors.version}
    : {available: false, reason: `SIC ${profile.sic} (${profile.sic_description ?? 'no description'}) has no sector in ${sectors.version}`};
}
