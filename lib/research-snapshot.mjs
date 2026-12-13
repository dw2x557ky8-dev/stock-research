// research-snapshot/1 (docs/ARCHITECTURE.md section 8): the file the asset-management app reads.
// Detail stays in the per-company files; this keeps what a portfolio view needs, with sources.
import fs from 'node:fs';
import {validateSchema} from './schema.mjs';

export const RESEARCH_SCHEMA = 'research-snapshot/1';
const schema = JSON.parse(fs.readFileSync(new URL('../schema/research-snapshot.schema.json', import.meta.url)));

// No nulls anywhere: a null would break the contract, so it is an error, not a fix-up.
export function findNulls(v, p = '$', out = []) {
  if (v === null) out.push(p);
  else if (Array.isArray(v)) v.forEach((x, i) => findNulls(x, `${p}[${i}]`, out));
  else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) findNulls(x, `${p}.${k}`, out);
  return out;
}

export function buildResearchSnapshot({companies, failed = [], sectors, macro, methods, cutoff, now = new Date()}) {
  const snap = {
    schema: RESEARCH_SCHEMA,
    generated_at: now.toISOString(),
    as_of: {cutoff, date: new Date(cutoff).toLocaleDateString('en-CA', {timeZone: 'America/New_York'}), timezone: 'America/New_York'},
    lineage: {macro: macro?.available ? {available: true, ...macro.provenance} : {available: false, reason: macro?.reason ?? 'No macro snapshot'}, methods},
    companies: [
      ...companies.map(c => ({ticker: c.ticker, cik: c.cik, name: c.name, available: true, sector: c.sector, macro_links: c.macro_links,
        price: c.price, returns: c.returns, summary: c.summary, ratios: c.ratios,
        valuation: Object.fromEntries(Object.entries(c.valuation).filter(([k]) => k !== 'history')), health: c.health})),
      ...failed.map(f => ({ticker: f.ticker, cik: f.cik ?? '0000000000', name: f.name ?? f.ticker, available: false, reason: f.reason})),
    ],
    sectors: sectors.map(s => ({id: s.id, name: s.name, etf: s.etf, rule_version: s.rule_version, members: s.members, rollups: s.rollups,
      etf_returns: s.etf_returns, macro: s.macro.available ? s.macro.modules : []})),
  };
  return snap;
}

export function checkResearchSnapshot(snap) {
  return [...validateSchema(snap, schema), ...findNulls(snap).map(p => `${p}: null is not allowed`)];
}
