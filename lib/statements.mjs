// Company statements from SEC company facts, with checks (docs/ARCHITECTURE.md sections 4 and 5).
import {lineSeries, withDerivedQ4, ttm, latestInstant} from './facts.mjs';
import {freshnessChecks} from './freshness.mjs';
import {rebuildFromLayouts} from './filing-calc.mjs';

const TOLERANCE = 0.005;   // accounting identities must hold within 0.5%
const close = (a, b) => Math.abs(a - b) <= TOLERANCE * Math.max(Math.abs(a), Math.abs(b), 1);
const BALANCE = ['total_assets', 'total_liabilities', 'liabilities_and_equity', 'equity', 'equity_with_nci', 'temporary_equity', 'cash', 'short_investments', 'debt_current', 'commercial_paper', 'debt_noncurrent', 'debt_total', 'lease_current', 'lease_noncurrent', 'lease_total'];
const NON_NEGATIVE = ['interest_expense', 'buybacks', 'revenue', 'total_assets', 'cash', 'short_investments', 'debt_current', 'commercial_paper', 'debt_noncurrent', 'debt_total', 'shares_outstanding', 'diluted_shares', 'basic_shares', 'capex', 'shares_repurchased', 'buyback_value', 'acquisitions'];
const NO_DERIVE = ['diluted_shares', 'basic_shares'];   // averages: a quarter is not a difference of year-to-date averages

// Gross profit where it is not filed: revenue - cost of revenue for the same period.
function deriveGrossProfit(lines) {
  const gp = lines.gross_profit.series, have = new Set(gp.filter(f => f.available).map(f => `${f.period.type}|${f.period.start}|${f.period.end}`));
  for (const r of lines.revenue.series) {
    const key = `${r.period.type}|${r.period.start}|${r.period.end}`;
    if (!r.available || have.has(key)) continue;
    const c = lines.cost_of_revenue.series.find(f => f.available && `${f.period.type}|${f.period.start}|${f.period.end}` === key);
    if (c) gp.push({period: r.period, available: true, value: r.value - c.value, unit: 'USD', calculation: {formula: 'revenue - cost_of_revenue', method: 'FM-4'}, inputs: [r.source ?? {derived: r.calculation}, c.source ?? {derived: c.calculation}]});
  }
  gp.sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type));
}

// FM-12: total assets and total liabilities where the company files the balance sheet total but not
// these two lines without a segment axis (Lennar's August 2026 10-Q tags them only by operating
// segment, which companyfacts leaves out). Total assets equals total liabilities and equity by
// definition; total liabilities is that total less total equity and any temporary equity filed for the date.
// Only for dates after the line's last filed value, so a company that never files the line keeps it blank.
function deriveBalanceTotals(lines) {
  const at = (line, end) => lines[line].series.find(f => f.available && f.period.end === end);
  const src = f => f.source ?? {derived: f.calculation};
  const lastFiled = line => lines[line].series.filter(f => f.available).at(-1)?.period.end;
  const lastA = lastFiled('total_assets'), lastL = lastFiled('total_liabilities');
  for (const le of lines.liabilities_and_equity.series.filter(f => f.available)) {
    const end = le.period.end;
    if (lastA && end > lastA)
      lines.total_assets.series.push({period: le.period, available: true, value: le.value, unit: 'USD',
        calculation: {formula: 'liabilities_and_equity', method: 'FM-12'}, inputs: [src(le)]});
    const e = at('equity_with_nci', end), t = at('temporary_equity', end);
    if (lastL && end > lastL && e)
      lines.total_liabilities.series.push({period: le.period, available: true, value: le.value - e.value - (t?.value ?? 0), unit: 'USD',
        calculation: {formula: `liabilities_and_equity - equity_with_nci${t ? ' - temporary_equity' : ''}`, method: 'FM-12'}, inputs: [src(le), src(e), ...(t ? [src(t)] : [])]});
  }
  for (const l of ['total_assets', 'total_liabilities']) lines[l].series.sort((a, b) => a.period.end.localeCompare(b.period.end));
}

// FM-14: a figure filed under a concept that covers only part of the line (us-gaap:Depreciation in
// depreciation and amortization) takes the rest from the concepts named in the line's `add_to`.
// A fiscal year without them keeps its figure. An interim period follows its fiscal year (the latest one
// when its own is not filed yet): with the rest where the year has it, else as filed; when the year has it and
// the period does not, the period is unavailable, so year-to-date differences never mix two bases.
function withAddedParts(series, line, spec, companyFacts, opts) {
  const key = p => `${p.type}|${p.start}|${p.end}`, partial = f => f.available && spec.add_to[f.source?.concept];
  const extra = new Map();
  for (const [concept, concepts] of Object.entries(spec.add_to))
    extra.set(concept, new Map(lineSeries(companyFacts, line, {...spec, concepts}, opts).filter(f => f.available && f.value >= 0).map(f => [key(f.period), f])));
  const rest = f => extra.get(f.source.concept).get(key(f.period)), years = series.filter(f => f.available && f.period.type === 'FY');
  return series.map(f => {
    if (!partial(f)) return f;
    const add = rest(f), year = f.period.type === 'FY' ? undefined : years.find(y => f.period.start >= y.period.start && f.period.end <= y.period.end) ?? years.at(-1);
    if (year && !(partial(year) && rest(year))) return f;
    if (!add) return year ? {period: f.period, available: false, withheld: true, reason: `Only depreciation is filed for the period ending ${f.period.end}, without the amortization the full year includes`, source: f.source} : f;
    return {period: f.period, available: true, value: f.value + add.value, unit: f.unit, calculation: {formula: 'depreciation + amortization of intangible assets', method: 'FM-14'},
      inputs: [{name: 'depreciation', value: f.value, unit: f.unit, source: f.source}, {name: 'amortization of intangible assets', value: add.value, unit: f.unit, source: add.source}]};
  });
}

// FM-15: tags approved for named companies only (a line's `for_companies`, by CIK). `concepts` are tried after
// the usual ones; `fiscal_year_concepts` fill only a fiscal year with no other figure.
function forCompany(fm, companyFacts) {
  const cik = String(companyFacts.cik).padStart(10, '0');
  return {...fm, lines: Object.fromEntries(Object.entries(fm.lines).map(([line, spec]) => {
    const own = spec.for_companies?.[cik];
    return [line, own ? {...spec, concepts: [...spec.concepts, ...(own.concepts ?? [])], fiscal_year_concepts: own.fiscal_year_concepts} : spec];
  }))};
}
function withFiscalYears(series, line, spec, companyFacts, opts) {
  const have = new Set(series.filter(f => f.available && f.period.type === 'FY').map(f => f.period.end));
  const add = lineSeries(companyFacts, line, {...spec, concepts: spec.fiscal_year_concepts}, opts).filter(f => f.available && f.period.type === 'FY' && !have.has(f.period.end));
  return [...series, ...add].sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type));
}

// FC-1: a period with no filed value takes the value rebuilt from the filing's own arithmetic (newest
// filing first, as for filed values). A rebuild that was needed but failed is a data check.
function withRebuilt(series, rebuilt) {
  const key = p => `${p.type}|${p.start ?? ''}|${p.end}`, have = new Set(series.filter(f => f.available).map(f => key(f.period)));
  const out = series.filter(f => f.available || !rebuilt.some(r => key(r.period) === key(f.period)));
  for (const r of rebuilt) if (!have.has(key(r.period))) { out.push(r); have.add(key(r.period)); }
  return out.sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type));
}

// companyFacts: the parsed companyfacts JSON. fm: config/concepts.json. artifact: {sha256, retrieved_at}.
// layouts: filing layouts (sources/edgar.mjs filingLayout) for the filings layoutNeeds named, each with its `lines`.
export function buildStatements(companyFacts, map, {cutoff, artifact, layouts = []} = {}) {
  const fm = forCompany(map, companyFacts);
  const lines = {}, checks = [];
  const rebuilt = layouts.length ? rebuildFromLayouts(companyFacts, fm, layouts, {cutoff}) : {facts: {}, problems: {}};
  for (const [line, spec] of Object.entries(fm.lines)) {
    let series = lineSeries(companyFacts, line, spec, {cutoff, artifact});
    if (spec.add_to) series = withAddedParts(series, line, spec, companyFacts, {cutoff, artifact});
    if (rebuilt.facts[line]?.length) series = withRebuilt(series, rebuilt.facts[line]);
    if (spec.kind === 'duration' && spec.unit !== 'USD/shares' && !NO_DERIVE.includes(line)) series = withDerivedQ4(series);
    // After the quarters are worked out, so none is a difference between the two sources.
    if (spec.fiscal_year_concepts) series = withFiscalYears(series, line, spec, companyFacts, {cutoff, artifact});
    // Sign check: a negative value where none is possible is rejected, not shown.
    if (NON_NEGATIVE.includes(line)) series = series.map(f => f.available && f.value < 0 ? {period: f.period, available: false, reason: `Negative ${line} (${f.value}) rejected`, source: f.source} : f);
    lines[line] = {kind: spec.kind, unit: spec.unit, series};
  }
  if (lines.gross_profit && lines.cost_of_revenue) deriveGrossProfit(lines);
  if (lines.liabilities_and_equity && lines.total_assets && lines.total_liabilities && lines.equity_with_nci) deriveBalanceTotals(lines);
  for (const [line, spec] of Object.entries(fm.lines))
    Object.assign(lines[line], spec.kind === 'duration' ? {ttm: ttm(lines[line].series, cutoff)} : {latest: latestInstant(lines[line].series, cutoff)});
  // Reported only while the line's current value is still missing: an old filing that could not be
  // rebuilt matters less once later filings cover the same periods.
  // The blank figure's own reason says why too, in plain words, so the page explains the gap where it is.
  for (const [line, list] of Object.entries(rebuilt.problems)) {
    const head = lines[line].ttm ? 'ttm' : 'latest';
    if (!list.length || lines[line][head]?.available) continue;
    const p = list[0];
    lines[line][head] = {...lines[line][head], reason: `Not filed for recent periods, and it could not be rebuilt from the company's own figures: in its ${p.filing.split(' ')[0]} filed ${p.filed}, ${p.plain}`,
      rebuild: {method: 'FC-1', filing: p.filing, problem: p.detail}};
    checks.push({id: `rebuild:${line}`, ok: false, method: 'FC-1', detail: p.detail, ...(list.length > 1 ? {more: list.length - 1} : {}),
      warning: `${line} could not be rebuilt from the filing's own arithmetic; it stays blank where not filed`});
  }
  // A line blank as too old while the company's filings are current: likely a new XBRL tag.
  checks.push(...freshnessChecks(companyFacts, fm, lines, cutoff));
  // Balance sheet identity on the latest date that reports total assets.
  const assets = lines.total_assets.latest;
  if (assets.available) {
    const at = d => lines[d].series.find(f => f.available && f.period.end === assets.period.end);
    const le = at('liabilities_and_equity'), l = at('total_liabilities'), e = at('equity_with_nci'), t = at('temporary_equity');
    const results = [];
    // The filed total is authoritative. The sum of parts is a second check; temporary (mezzanine)
    // equity, such as redeemable preferred stock, sits between liabilities and equity.
    if (le) results.push({id: 'identity:assets=liabilities+equity(total)', ok: close(assets.value, le.value), decisive: true, detail: `${assets.value} vs ${le.value}`});
    if (l && e) results.push({id: 'identity:assets=liabilities+equity', ok: close(assets.value, l.value + e.value + (t?.value ?? 0)), decisive: !le,
      detail: `${assets.value} vs ${l.value} + ${e.value}${t ? ` + ${t.value} temporary equity` : ''}`});
    checks.push(...results.map(({decisive, ...r}) => ({...r, date: assets.period.end, ...(r.ok || decisive ? {} : {warning: 'Parts do not add up; the filed total balances, so values are shown'})})));
    if (results.some(r => !r.ok && r.decisive)) {
      const reason = `Balance sheet for ${assets.period.end} fails ${results.filter(r => !r.ok && r.decisive).map(r => r.id).join(', ')}`;
      for (const b of BALANCE) lines[b].latest = {available: false, reason};
    }
  } else checks.push({id: 'identity:assets=liabilities+equity', ok: false, detail: 'No total assets filed'});
  return {cik: String(companyFacts.cik).padStart(10, '0'), name: companyFacts.entityName, cutoff, method: fm.version, lines, checks};
}
