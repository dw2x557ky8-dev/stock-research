// A company's P/E against the S&P 500 and its Fama-French sector (VAL-3, Part 3 stage 1). The
// index and sector figures come from the nightly S&P 500 batch (scripts/sp500.mjs); the company's
// P/E is its own-history figure for today (VAL-2), which uses the same trailing-EPS rule.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_AGE_DAYS = 7;

// Read the batch files from a directory. Returns {available, latest, history, source} or a reason.
export function loadSp500(dir, {cutoff}) {
  if (!dir) return {available: false, reason: 'The S&P 500 batch was not loaded in this build'};
  const f = path.join(dir, 'sp500-latest.json');
  if (!fs.existsSync(f)) return {available: false, reason: 'No S&P 500 batch file yet (it runs nightly)'};
  const bytes = fs.readFileSync(f);
  let latest;
  try { latest = JSON.parse(bytes); } catch { return {available: false, reason: 'The S&P 500 batch file is not valid JSON'}; }
  if (latest.schema !== 'sp500-pe/1') return {available: false, reason: `Unknown S&P 500 batch schema ${latest.schema}`};
  const age = (Date.parse(cutoff) - Date.parse(latest.price_date)) / 864e5;
  if (!(age <= MAX_AGE_DAYS)) return {available: false, reason: `The S&P 500 batch is from ${latest.price_date}, more than ${MAX_AGE_DAYS} days old`};
  let history = {rows: []};
  try { history = JSON.parse(fs.readFileSync(path.join(dir, 'sp500-history.json'), 'utf8')); } catch { /* history is optional */ }
  return {available: true, latest, history, source: {file: 'sp500-latest.json', sha256: createHash('sha256').update(bytes).digest('hex'), generated_at: latest.generated_at}};
}

// The typical return (VAL-5) from the batch, with where it came from.
export function typicalOf(sp) {
  if (!sp?.available) return {available: false, reason: sp?.reason ?? 'No S&P 500 batch'};
  const t = sp.latest.typical_return;
  if (!t?.available) return {available: false, reason: t?.reason ?? 'The S&P 500 batch does not have the typical return yet; the next nightly run adds it'};
  return {...t, period: {end: sp.latest.price_date}, source: sourceOf(sp, {coverage: `${t.coverage.companies} of ${t.coverage.companies_total} companies outside finance`})};
}

const rel = (a, b) => Number((a / b).toFixed(2));
const sourceOf = (sp, extra = {}) => ({publisher: 'S&P 500 batch (VAL-3)', holdings: sp.latest.sources?.holdings?.publisher, holdings_as_of: sp.latest.holdings_as_of, price_date: sp.latest.price_date, file_sha256: sp.source.sha256, ...extra});

// ownPe: part3.own_pe. sector: the company's sector (sectorOf result).
export function marketCompare(ownPe, sector, sp) {
  if (!sp?.available) return {available: false, reason: sp?.reason ?? 'No S&P 500 batch'};
  const L = sp.latest;
  const fig = (agg, label) => agg?.available
    ? {available: true, value: agg.value, unit: 'ratio', period: {end: L.price_date}, calculation: agg.calculation,
      coverage: agg.coverage, inputs: [{name: label, source: sourceOf(sp, {coverage: `${agg.coverage.members} of ${agg.coverage.members_total} members, ${agg.coverage.share_of_weight_pct}% of the weight`})}]}
    : {available: false, reason: agg?.reason ?? 'Not in the batch', coverage: agg?.coverage};
  const index = fig(L.index, 'S&P 500 members (SPY holdings)');
  const sec = sector?.id ? L.sectors.find(s => s.id === sector.id) : undefined;
  const sectorPe = sector?.id ? fig(sec, `${sector.code} members of the S&P 500`) : {available: false, reason: sector?.reason ?? 'No sector'};
  const cur = ownPe?.available ? ownPe.current : {available: false, reason: ownPe?.reason ?? 'No own-history P/E'};
  const vs = (b, name) => !cur?.available ? {available: false, reason: 'No P/E for the company today (see P/E now)'} : !b.available ? {available: false, reason: b.reason}
    : {available: true, value: rel(cur.value, b.value), unit: 'ratio', calculation: {formula: `company P/E (VAL-2) / ${name} P/E (VAL-3)`, method: 'VAL-3'},
      inputs: [{name: 'company P/E', value: cur.value, period: cur.period}, {name: `${name} P/E`, value: b.value, period: b.period}]};
  // History: the nightly rows, with the company's own daily P/E on the same days.
  const own = new Map((ownPe?.chart ?? []).map(([d, v]) => [d, v]));
  const rows = (sp.history?.rows ?? []).filter(r => r.index != null);
  return {
    available: true, method: 'VAL-3', formula: L.formula, holdings_as_of: L.holdings_as_of, price_date: L.price_date,
    index, sector: sectorPe, sector_info: sector?.id ? {id: sector.id, code: sector.code, name: sector.name} : undefined,
    vs_index: vs(index, 'S&P 500'), vs_sector: vs(sectorPe, 'sector'),
    sector_vs_index: index.available && sectorPe.available ? {available: true, value: rel(sectorPe.value, index.value), unit: 'ratio', calculation: {formula: 'sector P/E / S&P 500 P/E', method: 'VAL-3'}} : {available: false, reason: 'Needs both figures'},
    history: {start: rows[0]?.date, rows: rows.map(r => [r.date, r.index, sector?.id ? r.sectors?.[sector.id] ?? null : null, own.get(r.date) ?? null])},
    excluded_top: L.excluded.slice(0, 10),
  };
}
