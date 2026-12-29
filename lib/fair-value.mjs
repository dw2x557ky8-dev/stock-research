// Part 3 stage 2 (VAL-5): the yearly return today's price offers, against the typical S&P 500 company
// (config/val5.json, docs/ARCHITECTURE.md section 5e). No discount rate is chosen: the rate is solved
// from the market value, and the comparison rate is the median of the same figure across the S&P 500
// members outside finance (typicalReturn, run nightly by scripts/sp500.mjs). Anything missing makes a
// figure unavailable with the reason, never a guess.
import {macroSeries} from './backdrop.mjs';
import {cagr} from './part1.mjs';
import {durability} from './buffett.mjs';

const na = (reason, extra) => ({available: false, reason, ...extra});
const r2 = v => Number(v.toFixed(2));
const DAY = 864e5;
const NAMES = {net_income: 'net income', depreciation: 'depreciation and amortization', capex: 'capital spending'};
const fiscal = (L, line) => (L[line]?.series ?? []).filter(f => f.available && f.period.type === 'FY');
const ref = f => f.source ? {source: f.source} : f.calculation ? {calculation: f.calculation, ...(f.inputs ? {inputs: f.inputs} : {})} : {};
const tooOld = (end, cutoff, days) => cutoff && Date.parse(end) < Date.parse(cutoff) - days * DAY;

// Rule 1. The average of the last 3 fiscal years of net income + D&A - min(capital spending, D&A).
// `all_capex` is the same average with all capital spending charged, for companies spending heavily.
export function earningsBase(L, cfg, cutoff) {
  const n = cfg.earnings_base.fiscal_years, ni = fiscal(L, 'net_income').slice(-n), method = cfg.version;
  if (ni.length < n) return na(`Only ${ni.length} fiscal ${ni.length === 1 ? 'year' : 'years'} of net income filed (${n} needed)`);
  if (tooOld(ni.at(-1).period.end, cutoff, cfg.earnings_base.max_age_days)) return na(`The latest fiscal year filed ended ${ni.at(-1).period.end}, too long ago to use`);
  if (!ni.every((f, i) => i === 0 || (Date.parse(f.period.end) - Date.parse(ni[i - 1].period.end)) / DAY <= 380)) return na(`The last ${n} fiscal years filed are not back to back`);
  const years = [];
  for (const f of ni) {
    const at = line => fiscal(L, line).find(x => x.period.end === f.period.end), da = at('depreciation'), cx = at('capex');
    for (const [line, x] of [['depreciation', da], ['capex', cx]]) if (!x) return na(`No ${NAMES[line]} filed for the fiscal year ending ${f.period.end}`);
    const upkeep = Math.min(cx.value, da.value);
    years.push({end: f.period.end, net_income: f.value, depreciation: da.value, capex: cx.value, upkeep, value: f.value + da.value - upkeep, all_capex_value: f.value + da.value - cx.value,
      inputs: [['net_income', f], ['depreciation', da], ['capex', cx]].map(([line, x]) => ({name: `${NAMES[line]} FY ${f.period.end}`, value: x.value, unit: 'USD', ...ref(x)}))});
  }
  const mean = k => years.reduce((a, y) => a + y[k], 0) / n;
  return {available: true, value: mean('value'), unit: 'USD', period: {start: ni[0].period.start, end: ni.at(-1).period.end}, years,
    all_capex_value: mean('all_capex_value'), capex_to_depreciation: mean('depreciation') > 0 ? r2(mean('capex') / mean('depreciation')) : undefined,
    loss_years: ni.filter(f => f.value < 0).map(f => f.period.end),
    calculation: {formula: `average over ${n} fiscal years of net income + depreciation and amortization - the smaller of capital spending and depreciation and amortization`, method},
    inputs: years.flatMap(y => y.inputs)};
}

// Rule 2. The lower of the 5-year yearly sales growth and the 10-year trend (a least-squares line
// through the logarithm of yearly sales), capped.
export function ownGrowth(L, cfg, cutoff) {
  const g = cfg.growth, all = fiscal(L, 'revenue'), short = cagr(L, 'revenue', g.short_years);
  if (!short.available) return na(`Sales growth: ${short.reason}`);
  if (tooOld(all.at(-1).period.end, cutoff, cfg.earnings_base.max_age_days)) return na(`The latest fiscal year of sales ended ${all.at(-1).period.end}, too long ago to use`);
  const rows = all.slice(-g.trend_years).filter(f => f.value > 0);
  let trend = na(`Only ${rows.length} fiscal years of sales (${g.trend_min_years} needed)`);
  if (rows.length >= g.trend_min_years) {
    const x = rows.map(f => Date.parse(f.period.end) / DAY / 365.25), y = rows.map(f => Math.log(f.value)), mean = v => v.reduce((a, b) => a + b, 0) / v.length, mx = mean(x), my = mean(y);
    const slope = x.reduce((a, v, i) => a + (v - mx) * (y[i] - my), 0) / x.reduce((a, v) => a + (v - mx) ** 2, 0);
    trend = {available: true, value: r2((Math.exp(slope) - 1) * 100), unit: 'percent a year', years: rows.length, period: {start: rows[0].period.end, end: rows.at(-1).period.end},
      calculation: {formula: `least-squares line through the logarithm of sales over ${rows.length} fiscal years`, method: cfg.version}, inputs: rows.map(f => ({name: `sales FY ${f.period.end}`, value: f.value, unit: 'USD', ...ref(f)}))};
  }
  const useTrend = trend.available && trend.value < short.value, own = useTrend ? trend.value : short.value;
  return {available: true, value: Math.min(own, g.cap_percent), unit: 'percent a year', uncapped: own, capped: own > g.cap_percent, cap: g.cap_percent, basis: useTrend ? 'trend' : 'five_year', five_year: short, trend,
    calculation: {formula: `the lower of 5-year yearly sales growth and the 10-year sales trend, at most ${g.cap_percent}%`, method: cfg.version},
    inputs: [{name: '5-year yearly sales growth', value: short.value, unit: 'percent a year', period: short.period}, ...(trend.available ? [{name: `sales trend over ${trend.years} fiscal years`, value: trend.value, unit: 'percent a year', period: trend.period}] : [])]};
}

// Rule 3. What the future earnings are worth at yearly rate r. Growth moves in a straight line from g
// (year 1) to gT (year Y), then stays at gT forever. Rates are fractions; r must be above gT.
export function valueAt(base, g, gT, r, Y = 10) {
  let cash = base, pv = 0;
  for (let t = 1; t <= Y; t++) { cash *= 1 + g + (gT - g) * (t - 1) / (Y - 1); pv += cash / (1 + r) ** t; }
  return pv + cash * (1 + gT) / (r - gT) / (1 + r) ** Y;
}
function bisect(f, lo, hi) { for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (f(m) > 0) lo = m; else hi = m; } return (lo + hi) / 2; }

// Rule 4. The rate, in percent, at which valueAt equals the market value. Undefined when there is none.
export function solveReturn(base, growth, longRun, marketValue, cfg) {
  if (!(base > 0) || !(marketValue > 0)) return undefined;
  const g = growth / 100, gT = longRun / 100, f = r => valueAt(base, g, gT, r, cfg.long_run.stage_years) - marketValue;
  const lo = gT + 1e-6, hi = cfg.return_offered.max_percent / 100;
  return f(lo) > 0 && f(hi) < 0 ? bisect(f, lo, hi) * 100 : undefined;
}

// Rule 7. The starting growth, in percent, at which the worth at `rate` equals the market value.
// `below` or `above` when it lies outside the range searched.
export function solveGrowth(base, rate, longRun, marketValue, cfg) {
  const {min_percent: lo, max_percent: hi} = cfg.growth_needed, f = g => marketValue - valueAt(base, g / 100, longRun / 100, rate / 100, cfg.long_run.stage_years);
  return f(lo) <= 0 ? {below: lo} : f(hi) >= 0 ? {above: hi} : {value: bisect(f, lo, hi)};
}

// Rule 5. The median return offered across companies: [{cik, ticker, value}] with one row a company.
export function typicalReturn(rows, total, cfg) {
  const used = rows.filter(r => Number.isFinite(r.value)), v = used.map(r => r.value).sort((a, b) => a - b), m = v.length >> 1;
  const coverage = {companies: used.length, companies_total: total};
  if (used.length < cfg.typical.min_companies) return na(`Only ${used.length} companies have a return offered (${cfg.typical.min_companies} needed)`, {coverage, method: cfg.version});
  return {available: true, value: r2(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2), unit: 'percent a year', coverage, method: cfg.version,
    calculation: {formula: 'median return offered by S&P 500 companies outside finance', method: cfg.version}};
}

// Rule 6. The word for a gap to the typical return, in points. A word already set holds until the gap
// passes its line by the extra half point.
export function compareWord(gap, before, cfg) {
  const {band_points: k, extra_points_to_change: h} = cfg.wording, plain = gap > k ? 'above' : gap < -k ? 'below' : 'near';
  const holds = before === 'above' ? gap > k - h : before === 'below' ? gap < -k + h : before === 'near' ? Math.abs(gap) <= k + h : false;
  return holds && before !== plain ? {word: before, held: true} : {word: plain};
}

// The risk line: how the stock has moved with an S&P 500 fund. rows and market: checkPrices rows.
export function marketMoves(rows, market, cfg) {
  const c = cfg.risk;
  if (!market?.length) return na('No prices for the S&P 500 fund in this build');
  if (!rows?.length) return na('No price history');
  const m = new Map(market.map(r => [r.date, r.adj_close])), shared = rows.filter(r => m.has(r.date)).slice(-(c.days + 1)), pairs = [];
  if (Date.parse(rows.at(-1).date) - Date.parse(shared.at(-1)?.date ?? 0) > c.max_gap_days * DAY) return na('The S&P 500 fund prices stop well before the stock’s');
  for (let i = 1; i < shared.length; i++) pairs.push([m.get(shared[i].date) / m.get(shared[i - 1].date) - 1, shared[i].adj_close / shared[i - 1].adj_close - 1]);
  if (pairs.length < c.min_days) return na(`Only ${pairs.length} shared trading days of prices (${c.min_days} needed)`);
  const mean = k => pairs.reduce((a, q) => a + q[k], 0) / pairs.length, mx = mean(0), my = mean(1);
  const slope = r2(pairs.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0) / pairs.reduce((a, [x]) => a + (x - mx) ** 2, 0));
  return {available: true, value: slope, unit: 'multiple', word: slope > c.more_above ? 'more' : slope < c.less_below ? 'less' : 'same', days: pairs.length, period: {start: shared[0].date, end: shared.at(-1).date},
    calculation: {formula: `slope of the stock's daily returns on those of ${c.benchmark}, dividends included, over ${pairs.length} trading days`, method: cfg.version},
    inputs: [{name: 'the stock’s adjusted closes', source: {publisher: 'Tiingo', date: shared.at(-1).date}}, {name: `${c.benchmark} adjusted closes`, source: {publisher: 'Tiingo', date: shared.at(-1).date}}]};
}

// The page's rounding: whole dollars, cents under $20.
const about = v => v < 20 ? `$${v.toFixed(2)}` : `$${Math.round(v).toLocaleString('en-US')}`;
function warningsFor(base, growth, offered, allCapex, worth, allWorth, cfg) {
  const w = cfg.warnings, out = [];
  if (offered.available && offered.value > w.high_return_percent) out.push({id: 'high_return', text: `Yearly returns above ${w.high_return_percent}% have been too optimistic in our tests${worth.available ? ', so this fair value is probably too high' : ''}.`});
  if (base.available && base.loss_years.length) out.push({id: 'loss', text: `It had a loss in the last ${w.loss_fiscal_years} fiscal years. Our estimates for companies like this have been far less accurate.`});
  if (growth.available && growth.trend.available && growth.five_year.value - growth.trend.value >= w.growth_gap_points) out.push({id: 'growth_gap', text: `Its recent sales growth (${growth.five_year.value}% a year) is well above its longer record (${growth.trend.value}%).`});
  if (allCapex) out.push({id: 'capex', text: `It spends far more on equipment and buildings than the yearly wear on what it owns. Some of that may pay off as growth. If all of it counted as a cost, ${allCapex.available ? `the return would be ${allCapex.value.toFixed(1)}% a year${allWorth.available ? ` and the fair value about ${about(allWorth.value)}` : ''}` : 'no profit would be left to value'}.`});
  return out;
}

// statements, part1, valuation (VAL-1), price (latest), macro snapshot, longRun (CBO), typical (the
// nightly S&P 500 figure with its price_date), stock and market price rows, previous (this company's
// `word` record from the last build).
export function fairValueChecks({statements, part1, valuation, price, macro, longRun, typical, prices, market, previous}, cfg) {
  const L = statements.lines, method = cfg.version, cutoff = statements.cutoff, mc = valuation?.market_cap, lr = longRun ?? na('No long-run growth rate loaded');
  const base = earningsBase(L, cfg, cutoff), growth = ownGrowth(L, cfg, cutoff);
  const typ = typical ?? na('Not in the S&P 500 batch yet');
  const ten = macroSeries(macro, 'A-R1.10y'), tenFact = ten.available ? {available: true, name: ten.name, value: ten.value, period: {end: ten.reference}, source: ten.source} : na(ten.reason);
  const problem = !base.available ? {state: 'not enough history', reason: base.reason}
    : !(base.value > 0) ? {state: 'no steady profit to value', reason: 'Its average earnings over the last 3 fiscal years are zero or negative'}
    : !growth.available ? {state: 'not enough history', reason: growth.reason}
    : !lr.available ? {state: 'cannot be worked out', reason: `Long-run growth: ${lr.reason}`}
    : !mc?.available || !price?.available ? {state: 'cannot be worked out', reason: mc?.reason ?? price?.reason ?? 'No market value'} : undefined;
  const offer = b => { const v = solveReturn(b, growth.value, lr.value, mc.value, cfg); return v === undefined ? undefined : r2(v); };
  const inputs = problem ? [] : [{name: 'average yearly profit, adjusted', value: base.value, unit: 'USD'}, {name: 'growth at the start', value: growth.value, unit: 'percent a year'}, {name: lr.name, value: lr.value, unit: 'percent a year', source: lr.source}, {name: 'market value', value: mc.value, unit: 'USD'}];
  const v = problem ? undefined : offer(base.value);
  const offered = problem ? na(problem.reason) : v === undefined ? na(`The return is outside the range this can work out (up to ${cfg.return_offered.max_percent}%)`)
    : {available: true, value: v, unit: 'percent a year', price: price.close, price_date: price.date, start_growth: growth.value, long_run: lr.value, stage_years: cfg.long_run.stage_years,
      calculation: {formula: `the yearly rate at which earnings growing ${growth.value}% in year 1, moving in a straight line to ${lr.value}% by year ${cfg.long_run.stage_years} and staying there, add up to the market value`, method}, inputs};
  const state = problem?.state ?? (offered.available ? 'valued' : 'cannot be worked out');
  const points = (a, name, x) => !a.available ? na(a.reason) : !x.available ? na(x.reason) : {available: true, value: r2(a.value - x.value), unit: 'percentage points', calculation: {formula: `yearly return at this price - ${name}`, method}, inputs: [{name: 'yearly return at this price', value: a.value, unit: a.unit}, {name, value: x.value, unit: 'percent', period: x.period, source: x.source}]};
  const overTreasury = points(offered, '10-year Treasury', tenFact), gap = points(offered, 'typical return', typ);
  // A build without a comparison keeps the last word on file, so the half-point rule still applies when it returns.
  const before = previous?.method === method ? previous : undefined;
  const word = gap.available ? {available: true, ...compareWord(gap.value, before?.word, cfg), gap: gap.value, method} : {...na(gap.reason), ...(before?.word ? {word: before.word} : {}), method};
  const usable = offered.available && typ.available && typ.value - lr.value >= cfg.typical.min_spread_points;
  const why = !offered.available ? offered.reason : !typ.available ? typ.reason : 'The typical return is too close to the long-run growth rate to value anything at it';
  const at = {name: 'typical return', value: typ.value, unit: 'percent a year'};
  const needed = !usable ? na(why) : (() => { const s = solveGrowth(base.value, typ.value, lr.value, mc.value, cfg), v = s.value ?? s.below ?? s.above;
    return {available: true, value: r2(v), unit: 'percent a year', ...(s.below !== undefined ? {or_less: true} : s.above !== undefined ? {or_more: true} : {}),
      calculation: {formula: 'the year-1 growth at which the yearly return at this price would equal the typical return', method}, inputs: [...inputs.filter(i => i.name !== 'growth at the start'), at]}; })();
  const worthOf = (b, inputs) => !usable ? na(why) : (() => { const e = valueAt(b, growth.value / 100, lr.value / 100, typ.value / 100, cfg.long_run.stage_years);
    return {available: true, value: r2(price.close * e / mc.value), unit: 'USD/shares', equity_value: Math.round(e), calculation: {formula: 'price x the value of the future earnings at the typical return / market value', method}, inputs: [{name: 'price', value: price.close, unit: 'USD/shares', period: {end: price.date}}, ...inputs, at]}; })();
  const worth = worthOf(base.value, inputs);
  const heavy = !problem && base.capex_to_depreciation > cfg.warnings.capex_to_depreciation;
  const allInputs = heavy ? [{name: 'average yearly profit with all capital spending counted as a cost', value: base.all_capex_value, unit: 'USD'}, ...inputs.slice(1)] : [];
  const allWorth = !heavy ? undefined : base.all_capex_value > 0 ? worthOf(base.all_capex_value, allInputs) : na('No profit is left after all capital spending');
  const allCapex = heavy ? (() => { const v = offer(base.all_capex_value); return v === undefined ? na('No profit is left after all capital spending')
    : {available: true, value: v, unit: 'percent a year', calculation: {formula: 'the yearly return with all capital spending counted as a cost instead of the smaller of it and depreciation', method}, inputs: allInputs}; })() : undefined;
  return {method, state, ...(state === 'valued' ? {} : {reason: offered.reason}), return_offered: offered, over_treasury: overTreasury, typical: typ, word, gap,
    earnings_base: base, growth, growth_needed: needed, worth, ...(allCapex ? {all_capex_return: allCapex, all_capex_worth: allWorth} : {}), warnings: warningsFor(base, growth, offered, allCapex, worth, allWorth, cfg),
    risk: marketMoves(prices?.rows, market?.rows, cfg), durability: durability(L, part1, cfg),
    rules: {earnings: cfg.earnings_base.text, growth: cfg.growth.text, return_offered: cfg.return_offered.text, typical: cfg.typical.text, wording: cfg.wording.text, risk: cfg.risk.text},
    macro: {ten_year: tenFact, long_run: lr,
      nominal_gdp_now: (() => { const n = macroSeries(macro, 'B-G1.ngdp-4q'); return n.available ? {available: true, name: n.name, value: n.value, period: {end: n.reference}} : na(n.reason); })()}};
}
