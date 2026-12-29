// One company's research record: profile, sector, price, statements, valuation, macro links.
import {buildStatements} from './statements.mjs';
import {checkPrices, latestPrice, totalReturns} from './prices.mjs';
import {valuation} from './valuation.mjs';
import {sectorOf} from './sector-map.mjs';
import {buildPart1} from './part1.mjs';
import {analystRatio} from './analyst.mjs';
import {peHistory} from './pe-history.mjs';
import {marketCompare, typicalOf} from './market.mjs';
import {describe} from './business.mjs';
import {fairValueChecks} from './fair-value.mjs';
import {managementChecks} from './management.mjs';
import {isFinance, financePanel} from './finance.mjs';

const SUMMARY_LINES = ['revenue', 'gross_profit', 'operating_income', 'net_income', 'operating_cash_flow', 'capex'];
const BALANCE_LINES = ['total_assets', 'total_liabilities', 'equity', 'cash', 'short_investments', 'debt_current', 'commercial_paper', 'debt_noncurrent', 'shares_outstanding'];

export const SMA_DAYS = 200;
export const CHART_METHOD = {id: 'PX-1', columns: ['date', 'close', 'adj_close', 'sma200_adj'],
  sma200_adj: `mean of the last ${SMA_DAYS} daily adjusted closes up to and including the date; left out until ${SMA_DAYS} days exist`,
  sampling: 'daily for the last two years, the first trading day of each week before'};

// Price history for charts (PX-1): [date, close, adj_close, sma200_adj?]. The average is computed
// on every daily row before downsampling, so weekly points carry the true daily-based average.
export function chartPrices(rows) {
  if (!rows.length) return [];
  const recent = new Date(rows.at(-1).date); recent.setUTCFullYear(recent.getUTCFullYear() - 2);
  const cut = recent.toISOString().slice(0, 10), out = [];
  let week, sum = 0;
  rows.forEach((r, i) => {
    sum += r.adj_close; if (i >= SMA_DAYS) sum -= rows[i - SMA_DAYS].adj_close;
    const p = i >= SMA_DAYS - 1 ? [r.date, r.close, r.adj_close, Number((sum / SMA_DAYS).toFixed(4))] : [r.date, r.close, r.adj_close];
    if (r.date >= cut) { out.push(p); return; }
    const w = Math.floor(Date.parse(r.date) / (7 * 864e5));
    if (w !== week) { out.push(p); week = w; }
  });
  return out;
}

const pct = (a, b) => b > 0 ? Number(((a / b - 1) * 100).toFixed(2)) : undefined;

// Margins and growth from the statements, each citing its inputs' periods.
function ratios(L) {
  const out = {};
  const margin = (k, num) => {
    const n = L[num].ttm, r = L.revenue.ttm;
    out[k] = !n.available ? {available: false, reason: n.reason} : !r.available ? {available: false, reason: r.reason} : r.value <= 0 ? {available: false, reason: 'No revenue'}
      : {available: true, value: Number((n.value / r.value * 100).toFixed(2)), unit: 'percent', calculation: {formula: `${num}_ttm / revenue_ttm`, method: 'FM-4'}, inputs: [{name: `${num}_ttm`, value: n.value, period: n.period}, {name: 'revenue_ttm', value: r.value, period: r.period}]};
  };
  margin('gross_margin', 'gross_profit'); margin('operating_margin', 'operating_income'); margin('net_margin', 'net_income');
  const fy = L.revenue.series.filter(f => f.available && f.period.type === 'FY');
  const [prev, last] = fy.slice(-2);
  const g = prev && last ? pct(last.value, prev.value) : undefined;
  out.revenue_growth_fy = g === undefined ? {available: false, reason: 'Fewer than two fiscal years of revenue'}
    : {available: true, value: g, unit: 'percent', period: last.period, calculation: {formula: 'revenue(FY) / revenue(FY-1) - 1', method: 'FM-4'}, inputs: [last.source, prev.source]};
  let debt = ['debt_current', 'commercial_paper', 'debt_noncurrent'].map(k => L[k].latest).filter(f => f.available);
  if (!debt.length && L.debt_total?.latest.available) debt = [L.debt_total.latest];
  const eq = L.equity.latest;
  out.debt_to_equity = !eq.available ? {available: false, reason: eq.reason ?? 'No equity filed'} : eq.value <= 0 ? {available: false, reason: 'Equity is not positive'} : !debt.length ? {available: false, reason: 'No debt lines filed'}
    : {available: true, value: Number((debt.reduce((a, f) => a + f.value, 0) / eq.value).toFixed(4)), unit: 'ratio', calculation: {formula: 'debt / equity', method: 'FM-4'}, inputs: [...debt.map(f => f.source ?? {derived: f.calculation}), eq.source]};
  return out;
}

// inputs: {ticker, profile, companyFacts, factsArtifact, priceRows, priceArtifact, priceReason, macro, previousWord}
// market: checked prices of the S&P 500 fund (checkPrices), for the risk line.
export function buildCompany(input, {fm, sectors, shareClasses, coverage, cutoff, part1, sp500, val5, mgmt, fin, longRun, market}) {
  const {ticker, profile, macro} = input;
  const sector = sectorOf(profile, sectors);
  const sectorDef = sector.id ? sectors.sectors.find(s => s.id === sector.id) : undefined;
  const statements = input.companyFacts ? buildStatements(input.companyFacts, fm, {cutoff, artifact: input.factsArtifact, layouts: input.layouts})
    : buildStatements({cik: profile.cik, entityName: profile.name, facts: {}}, fm, {cutoff});
  const prices = checkPrices(input.priceRows ?? [], {cutoff});
  const price = prices.rows.length ? latestPrice(prices, input.priceArtifact) : {available: false, reason: input.priceReason ?? 'No prices before the cutoff'};
  const val = valuation({statements, price, ticker, sector, shareClasses, macro, prices, cover: input.cover});
  const L = statements.lines;
  const p1 = part1 ? {...buildPart1(statements, part1), analyst: analystRatio(input.recommendations ?? {available: false, reason: 'Not fetched in this build'}, {ticker, cutoff})} : undefined;
  const unavailable = [];
  for (const [k, v] of Object.entries(val)) if (v?.available === false) unavailable.push(`${k}: ${v.reason}`);
  for (const k of SUMMARY_LINES) if (!L[k].ttm.available) unavailable.push(`${k}: ${L[k].ttm.reason}`);
  return {
    ticker, cik: profile.cik, name: profile.name, available: true,
    profile: {exchanges: profile.exchanges, sic: profile.sic, sic_description: profile.sic_description, fiscal_year_end: profile.fiscal_year_end, source: profile.source},
    sector,
    macro_links: sectorDef ? sectorDef.modules : [],
    price, returns: totalReturns(prices, input.priceArtifact),
    chart: chartPrices(prices.rows),
    chart_method: {...CHART_METHOD, source: {publisher: 'Tiingo', kind: 'eod', url: input.priceArtifact?.url, retrieved_at: input.priceArtifact?.retrieved_at}},
    statements: {method: statements.method, lines: L, checks: statements.checks},
    summary: Object.fromEntries([...SUMMARY_LINES.map(k => [`${k}_ttm`, L[k].ttm]), ...BALANCE_LINES.map(k => [k, L[k].latest])]),
    ratios: ratios(L),
    shares: val.market_cap.available ? val.market_cap.inputs[1] : (input.cover?.available ? {available: true, value: input.cover.classes.reduce((a, c) => a + c.value, 0), source: input.cover.source} : {available: false, reason: val.market_cap.reason}),
    valuation: val,
    part3: (() => { const own_pe = prices.rows.length ? peHistory(statements, prices, {ticker, shareClasses}) : {available: false, reason: price.reason ?? 'No prices'};
      return {own_pe, market: marketCompare(own_pe, sector, sp500), ...(isFinance(sector, fin) ? {finance: financePanel({statements, valuation: val, ticker, shareClasses}, fin)}
          : {checks: val5 ? fairValueChecks({statements, part1: p1, valuation: val, price, macro, longRun, typical: typicalOf(sp500), prices, market, previous: input.previousWord}, val5) : undefined,
            ...(mgmt ? {management: managementChecks({statements, part1: p1, prices}, mgmt)} : {})})}; })(),
    part2: describe(profile, input.annual ?? {available: false, reason: 'Not fetched in this build'}),
    part1: p1,
    health: {price_rejected: prices.rejected.length, price_flags: prices.flags, checks_failed: statements.checks.filter(c => !c.ok).map(c => c.id), unavailable},
  };
}

// A company kept from an earlier build because its new prices can't be read: the fair value checks are
// worked out again under today's rules, from today's filings and that build's price and market value.
// Everything else stays as that build had it.
export function refreshChecks(kept, input, options) {
  if (!kept.part3?.checks) return;
  const fresh = buildCompany({...input, priceRows: []}, options);
  kept.part3.checks = fairValueChecks({statements: fresh.statements, part1: fresh.part1, valuation: kept.valuation, price: kept.price, macro: input.macro, longRun: options.longRun,
    typical: typicalOf(options.sp500), prices: {rows: (kept.chart ?? []).map(([date, close, adj_close]) => ({date, close, adj_close}))}, market: options.market, previous: input.previousWord}, options.val5);
}
