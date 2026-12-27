// Sector rollups (docs/ARCHITECTURE.md section 6), one per Fama-French 12 group. Only values that passed their checks are
// used, and every rollup says how many members it covers.
import {macroBackdrop} from './backdrop.mjs';
import {shownPe} from './pe-history.mjs';

const median = v => { const s = [...v].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function rollup(members, pick, formula) {
  const used = members.map(c => [c.ticker, pick(c)]).filter(([, f]) => f?.available);
  if (!used.length) return {available: false, reason: 'No member has this value', members_used: 0, members_total: members.length};
  return {available: true, value: Number(median(used.map(([, f]) => f.value)).toFixed(4)), unit: used[0][1].unit,
    members_used: used.length, members_total: members.length, calculation: {formula, method: 'SM-2'}, inputs: used.map(([t, f]) => ({ticker: t, value: f.value}))};
}

// Aggregate P/E: total market cap over total earnings of members with positive earnings.
function aggregatePe(members) {
  const used = members.filter(c => c.valuation.market_cap.available && c.summary.net_income_ttm.available && c.summary.net_income_ttm.value > 0);
  if (!used.length) return {available: false, reason: 'No member with a market value and positive earnings', members_used: 0, members_total: members.length};
  const mc = used.reduce((a, c) => a + c.valuation.market_cap.value, 0), ni = used.reduce((a, c) => a + c.summary.net_income_ttm.value, 0);
  return {available: true, value: Number((mc / ni).toFixed(4)), unit: 'ratio', members_used: used.length, members_total: members.length,
    calculation: {formula: 'sum(market_cap) / sum(net_income_ttm), members with positive earnings', method: 'SM-2'}, inputs: used.map(c => ({ticker: c.ticker, market_cap: c.valuation.market_cap.value, net_income_ttm: c.summary.net_income_ttm.value}))};
}

// companies: buildCompany results. sectors: loadSectorMap result.
export function buildSectors(companies, sectors, {macro, now} = {}) {
  return sectors.sectors.map(def => {
    const members = companies.filter(c => c.sector?.id === def.id);
    return {
      id: def.id, ff: def.ff, code: def.code, name: def.name, detail: def.detail, sic_ranges: def.ranges, why: def.why, rule_version: sectors.version,
      classification: {name: sectors.classification.name, publisher: sectors.classification.publisher, url: sectors.classification.url, file_sha256: sectors.classification.file_sha256},
      members: members.map(c => c.ticker),
      rollups: members.length ? {
        pe_aggregate: aggregatePe(members),
        pe_median: rollup(members, shownPe, 'median of member P/E, as shown on each company page'),
        ev_sales_median: rollup(members, c => c.valuation.ev_sales_ttm, 'median of member EV/sales (TTM)'),
        operating_margin_median: rollup(members, c => c.ratios.operating_margin, 'median of member operating margin (TTM)'),
        revenue_growth_median: rollup(members, c => c.ratios.revenue_growth_fy, 'median of member revenue growth (latest FY)'),
        debt_to_equity_median: rollup(members, c => c.ratios.debt_to_equity, 'median of member debt/equity'),
        return_1y_median: rollup(members, c => c.returns['1y'], 'median of member 1-year total return'),
      } : {available: false, reason: 'No tracked companies in this sector yet'},
      macro: macroBackdrop(macro, {sector: {...def, version: sectors.version}, outlookModules: sectors.outlook_modules, now}),
    };
  });
}
