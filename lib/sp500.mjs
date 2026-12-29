// S&P 500 and Fama-French sector P/E (VAL-3, Part 3 stage 1), built nightly from:
//   - the SPY daily holdings (State Street): members, weights and the shares the fund holds;
//   - SEC company facts: each member's quarterly net income, diluted shares and diluted EPS,
//     through the same statement build (FM-4) as the company pages;
//   - Finnhub quotes: each member's latest price;
//   - SEC submissions: each member's SIC code, grouped by the Fama-French 12 map (SM-2).
//
// The P/E is the P/E of the fund's portfolio, which tracks the index:
//   P/E = sum(shares held x price) / sum(shares held x trailing EPS)
// with trailing EPS = net income over the latest 4 quarters / diluted shares of the latest quarter
// that has a count (the same rule as VAL-2, so a company's own P/E compares like with like).
// Losses stay in (they lower the earnings sum, as in the published index figure). A member whose
// numbers fail a check is left out of both sums, with its reason and weight listed; coverage says
// how much of the index is in the figure.
import {sectorOf} from './sector-map.mjs';
import {earningsBase, ownGrowth, solveReturn, typicalReturn} from './fair-value.mjs';
import {tradedShares} from './valuation.mjs';

export const METHOD = 'VAL-3';
const DAY = 864e5;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const r4 = v => Number(v.toFixed(4));
export const FORMULA = 'sum(SPY shares held x price) / sum(SPY shares held x trailing EPS); trailing EPS = net income over the latest 4 quarters / diluted shares of the latest quarter with a count';

const isQ = r => r.start && days(r.start, r.end) >= 80 && days(r.start, r.end) <= 115;
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

// Quarterly records from a company's statements (FM-4, the same build as the company pages,
// fourth quarters derived from the 10-K): {ni, shares, eps} of [{start, end, val, accn | derived}].
export function recordsFromStatements(statements) {
  const rec = k => (statements.lines[k]?.series ?? []).filter(f => f.available && f.period.type === 'Q')
    .map(f => ({start: f.period.start, end: f.period.end, val: f.value, ...(f.source ? {accn: f.source.accession} : {derived: f.calculation?.formula ?? true})}));
  return {ni: rec('net_income'), shares: rec('diluted_shares'), eps: rec('eps_diluted')};
}

// What the typical return (VAL-5) needs from a member's statements: the earnings base, own growth and
// the share count in units of the ticker held, by the same rules as the company pages.
export function fairValueRecord(statements, {ticker, shareClasses, cfg}) {
  const base = earningsBase(statements.lines, cfg, statements.cutoff), growth = ownGrowth(statements.lines, cfg, statements.cutoff), shares = tradedShares(statements, ticker, shareClasses);
  const slim = f => f.available ? {available: true, value: f.value} : {available: false, reason: f.reason};
  return {ticker, base: slim(base), growth: slim(growth), shares: slim(shares)};
}

// Median return offered across members outside finance, one row a company (its first line). A line whose
// price or share count fails the batch's own checks is left out, as is one whose two share counts disagree.
function typical(lines, companies, fairValue, checks) {
  const {cfg, longRun} = fairValue, seen = new Set(), rows = [], left = [];
  if (!longRun?.available) return {available: false, reason: `Long-run growth: ${longRun?.reason ?? 'not loaded'}`, method: cfg.version};
  for (const l of lines) {
    if (!l.cik || l.sector === 'money') continue;
    const r = companies.get(l.cik)?.fair_value;
    if (r && r.ticker !== l.ticker || seen.has(l.cik)) continue;
    seen.add(l.cik);
    const drop = reason => left.push({ticker: l.ticker, reason}), k = cfg.typical.share_count_max_ratio;
    if (!l.sector) { drop('No sector'); continue; }
    if (!r) { drop('No SEC company facts'); continue; }
    // No current cover-page count (some utilities): the diluted count behind the member's trailing EPS.
    const shares = r.shares.available ? r.shares : l.diluted_shares && !l.traded_units_per_reported_share ? {available: true, value: l.diluted_shares} : r.shares;
    const bad = [r.base, r.growth, shares].find(f => !f.available);
    if (bad) { drop(bad.reason); continue; }
    if (!(r.base.value > 0)) { drop('Average earnings are zero or negative'); continue; }
    if (!(l.price > 0)) { drop('No price'); continue; }
    if (l.price_check !== undefined && Math.abs(l.price_check - 1) > checks.price) { drop('The price does not fit the SPY weight'); continue; }
    if (l.share_check !== undefined && (l.share_check < checks.shares[0] || l.share_check > checks.shares[1])) { drop('The share count does not fit SPY\'s holding'); continue; }
    const filed = l.diluted_shares && !l.traded_units_per_reported_share ? shares.value / l.diluted_shares : 1;
    if (filed > k || filed < 1 / k) { drop(`Its two filed share counts disagree (${r4(filed)}x)`); continue; }
    const value = solveReturn(r.base.value, r.growth.value, longRun.value, shares.value * l.price, cfg);
    if (value === undefined) { drop('The return is outside the range this can work out'); continue; }
    l.return_offered = Number(value.toFixed(2));
    rows.push({cik: l.cik, ticker: l.ticker, value});
  }
  return {...typicalReturn(rows, seen.size, cfg), long_run: longRun.value, left_out: left};
}

// Trailing earnings per share for one company.
export function trailingEps({ni, shares, eps}, today) {
  const q = (ni ?? []).filter(isQ).sort((a, b) => a.end.localeCompare(b.end));
  const last4 = q.slice(-4);
  if (last4.length < 4) return {available: false, reason: 'Fewer than 4 quarters of net income filed'};
  if (!last4.every((x, i) => i === 0 || Math.abs(days(last4[i - 1].end, x.start) - 1) <= 4)) return {available: false, reason: 'The latest 4 quarters of net income are not back to back'};
  if (days(last4[3].end, today) > 200) return {available: false, reason: `Latest quarter ends ${last4[3].end}, more than 200 days ago`};
  const ttm = last4.reduce((a, x) => a + x.val, 0);
  const inWindow = r => isQ(r) && r.end >= last4[0].start && r.end <= addDays(last4[3].end, 4);
  let sh = (shares ?? []).filter(r => inWindow(r) && !r.derived).sort((a, b) => a.end.localeCompare(b.end)).at(-1), implied = false;
  if (!sh) {
    // No diluted share count filed (often the case with several share classes): net income /
    // diluted EPS of the same quarter stands in.
    const pairs = last4.filter(x => !x.derived).map(x => [x, (eps ?? []).find(e => e.start === x.start && e.end === x.end && !e.derived)]).filter(([, e]) => e && e.val !== 0);
    const [x, e] = pairs.at(-1) ?? [];
    if (x) { sh = {start: x.start, end: x.end, val: x.val / e.val, accn: e.accn}; implied = true; }
  }
  if (!sh || !(sh.val > 0)) return {available: false, reason: 'No diluted share count or diluted EPS filed for the latest quarters (company facts leave out figures reported per share class)'};
  return {available: true, value: ttm / sh.val, net_income_ttm: ttm, shares: sh.val, shares_implied: implied, shares_period: {start: sh.start, end: sh.end}, shares_accn: sh.accn,
    quarters: last4.map(x => ({start: x.start, end: x.end, value: x.val, ...(x.derived ? {derived: x.derived} : {accn: x.accn})}))};
}

const median = v => { const s = [...v].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Aggregate P/E over the members that passed every check.
function aggregate(lines) {
  const used = lines.filter(l => !l.excluded);
  const mv = used.reduce((a, l) => a + l.market_value, 0), e = used.reduce((a, l) => a + l.earnings, 0);
  const w = used.reduce((a, l) => a + l.weight, 0), wAll = lines.reduce((a, l) => a + l.weight, 0);
  const coverage = {members: used.length, members_total: lines.length, weight_pct: r4(w), weight_total_pct: r4(wAll), share_of_weight_pct: wAll ? Number((w / wAll * 100).toFixed(2)) : 0,
    losses: used.filter(l => l.earnings < 0).length};
  if (!used.length) return {available: false, reason: 'No member passed its checks', coverage};
  if (!(e > 0)) return {available: false, reason: 'Members\' trailing earnings add up to zero or less', coverage};
  if (coverage.share_of_weight_pct < 80) return {available: false, reason: `Only ${coverage.share_of_weight_pct}% of the weight passed its checks (80% needed)`, coverage};
  return {available: true, value: Number((mv / e).toFixed(2)), unit: 'ratio', earnings_yield_pct: Number((e / mv * 100).toFixed(3)), coverage,
    calculation: {formula: FORMULA, method: METHOD}};
}

// holdings: parseHoldings result. companies: Map cik -> {ni, shares, eps} frame records.
// fairValue: {cfg: config/val5.json, longRun} for the typical return; companies then carry fair_value.
// tickers: SEC company_tickers.json. quotes: Map ticker -> getQuote result. profiles: Map cik -> {sic, name}.
export function buildSp500({holdings, tickers, companies, quotes, profiles, sectors, shareClasses, today, fairValue}) {
  const byTicker = new Map(Object.values(tickers ?? {}).map(t => [String(t.ticker).toUpperCase().replace(/[./]/g, '-'), String(t.cik_str).padStart(10, '0')]));
  const lines = holdings.holdings.map(h => {
    const cik = byTicker.get(h.ticker);
    const l = {ticker: h.ticker, name: h.name, cik, weight: h.weight, shares_held: h.shares_held};
    if (!cik) return {...l, excluded: 'Ticker is not in the SEC company list'};
    const prof = profiles.get(cik);
    l.sector = prof?.sic ? sectorOf({sic: prof.sic}, sectors).id : undefined;
    if (prof?.sic) l.sic = prof.sic;
    const q = quotes.get(h.ticker);
    if (!q?.available) return {...l, excluded: `No price: ${q?.reason ?? 'not fetched'}`};
    l.price = q.price; l.price_time = q.time;
    l.market_value = h.shares_held * q.price;
    const eps = trailingEps(companies.get(cik) ?? {}, today);
    if (!eps.available) return {...l, excluded: eps.reason};
    const ratio = shareClasses?.companies?.[cik]?.traded_units_per_reported_share?.[h.ticker] ?? 1;
    l.eps_ttm = eps.value * ratio; l.net_income_ttm = eps.net_income_ttm; l.diluted_shares = eps.shares; l.shares_implied = eps.shares_implied;
    l.shares_period = eps.shares_period; l.quarters = eps.quarters; if (ratio !== 1) l.traded_units_per_reported_share = ratio;
    l.earnings = h.shares_held * l.eps_ttm;
    return l;
  });

  // Check 1, price: each line's market value over its SPY weight should be the same for every
  // line (the fund's value). A line far from the median has a price that does not fit the holding.
  const priced = lines.filter(l => l.market_value > 0 && l.weight > 0);
  const k = median(priced.map(l => l.market_value / l.weight));
  for (const l of priced) { l.price_check = r4(l.market_value / l.weight / k); if (!l.excluded && Math.abs(l.price_check - 1) > 0.15) l.excluded = `Price ${l.price} does not fit the SPY weight (${l.price_check}x the fund-wide value)`; }

  // Check 2, share basis: the fund holds about the same fraction of every company's float, so
  // shares held / diluted shares should sit near the median fraction. Far off means a split or a
  // share-class mismatch between the filing and the price.
  const perCik = new Map();
  for (const l of lines) if (l.diluted_shares && !l.traded_units_per_reported_share) perCik.set(l.cik, (perCik.get(l.cik) ?? 0) + l.shares_held);
  const frac = new Map([...perCik].map(([cik, held]) => [cik, held / lines.find(l => l.cik === cik).diluted_shares]));
  const f = median([...frac.values()]);
  for (const l of lines) if (frac.has(l.cik)) {
    l.share_check = r4(frac.get(l.cik) / f);
    if (!l.excluded && (l.share_check < 0.3 || l.share_check > 1.5)) l.excluded = `Shares held by SPY do not fit the filed share count (${l.share_check}x the usual fraction): the count has likely changed since the filing (split, merger or share class)`;
  }

  const dates = lines.filter(l => l.price_time).map(l => l.price_time.slice(0, 10));
  const priceDate = [...new Set(dates)].sort((a, b) => dates.filter(d => d === b).length - dates.filter(d => d === a).length)[0];
  const index = aggregate(lines);
  const bySector = sectors.sectors.map(s => ({id: s.id, ff: s.ff, code: s.code, name: s.name, ...aggregate(lines.filter(l => l.sector === s.id))}));
  const typical_return = fairValue ? typical(lines, companies, fairValue, {price: 0.15, shares: [0.3, 1.5]}) : undefined;
  const unassigned = lines.filter(l => !l.sector);
  return {
    method: METHOD, formula: FORMULA, holdings_as_of: holdings.as_of, price_date: priceDate, today,
    checks: {price: {fund_value_median: Math.round(k), tolerance: 0.15}, share_basis: {median_fraction: r4(f), range: [0.3, 1.5]}},
    index, sectors: bySector, ...(typical_return ? {typical_return} : {}),
    excluded: lines.filter(l => l.excluded).map(l => ({ticker: l.ticker, weight: l.weight, reason: l.excluded})).sort((a, b) => b.weight - a.weight),
    unassigned_sector: unassigned.map(l => l.ticker),
    members: lines.map(l => ({...l, ...(l.eps_ttm !== undefined ? {eps_ttm: r4(l.eps_ttm)} : {}), ...(l.eps_ttm > 0 ? {pe: Number((l.price / l.eps_ttm).toFixed(2))} : {})})),
  };
}

// The nightly history row kept in sp500-history.json.
export const historyRow = s => ({date: s.price_date, holdings_as_of: s.holdings_as_of, index: s.index.available ? s.index.value : null, coverage_pct: s.index.coverage.share_of_weight_pct,
  ...(s.typical_return?.available ? {typical_return: s.typical_return.value} : {}),
  sectors: Object.fromEntries(s.sectors.map(x => [x.id, x.available ? x.value : null]))});
