// Company statements from SEC company facts, with checks (docs/ARCHITECTURE.md sections 4 and 5).
import {lineSeries, withDerivedQ4, ttm, latestInstant} from './facts.mjs';

const TOLERANCE = 0.005;   // accounting identities must hold within 0.5%
const close = (a, b) => Math.abs(a - b) <= TOLERANCE * Math.max(Math.abs(a), Math.abs(b), 1);
const BALANCE = ['total_assets', 'total_liabilities', 'liabilities_and_equity', 'equity', 'equity_with_nci', 'cash', 'short_investments', 'debt_current', 'commercial_paper', 'debt_noncurrent'];
const NON_NEGATIVE = ['revenue', 'total_assets', 'cash', 'short_investments', 'debt_current', 'commercial_paper', 'debt_noncurrent', 'shares_outstanding', 'diluted_shares', 'capex'];

// companyFacts: the parsed companyfacts JSON. fm: config/concepts.json. artifact: {sha256, retrieved_at}.
export function buildStatements(companyFacts, fm, {cutoff, artifact} = {}) {
  const lines = {}, checks = [];
  for (const [line, spec] of Object.entries(fm.lines)) {
    let series = lineSeries(companyFacts, line, spec, {cutoff, artifact});
    if (spec.kind === 'duration' && spec.unit !== 'USD/shares' && line !== 'diluted_shares') series = withDerivedQ4(series);
    // Sign check: a negative value where none is possible is rejected, not shown.
    if (NON_NEGATIVE.includes(line)) series = series.map(f => f.available && f.value < 0 ? {period: f.period, available: false, reason: `Negative ${line} (${f.value}) rejected`, source: f.source} : f);
    lines[line] = {kind: spec.kind, unit: spec.unit, series,
      ...(spec.kind === 'duration' ? {ttm: ttm(series)} : {latest: latestInstant(series)})};
  }
  // Balance sheet identity on the latest date that reports total assets.
  const assets = lines.total_assets.latest;
  if (assets.available) {
    const at = d => lines[d].series.find(f => f.available && f.period.end === assets.period.end);
    const le = at('liabilities_and_equity'), l = at('total_liabilities'), e = at('equity_with_nci');
    const results = [];
    if (le) results.push({id: 'identity:assets=liabilities+equity(total)', ok: close(assets.value, le.value), detail: `${assets.value} vs ${le.value}`});
    if (l && e) results.push({id: 'identity:assets=liabilities+equity', ok: close(assets.value, l.value + e.value), detail: `${assets.value} vs ${l.value} + ${e.value}`});
    checks.push(...results.map(r => ({...r, date: assets.period.end})));
    if (results.some(r => !r.ok)) {
      const reason = `Balance sheet for ${assets.period.end} fails ${results.filter(r => !r.ok).map(r => r.id).join(', ')}`;
      for (const b of BALANCE) lines[b].latest = {available: false, reason};
    }
  } else checks.push({id: 'identity:assets=liabilities+equity', ok: false, detail: 'No total assets filed'});
  return {cik: String(companyFacts.cik).padStart(10, '0'), name: companyFacts.entityName, cutoff, method: fm.version, lines, checks};
}
