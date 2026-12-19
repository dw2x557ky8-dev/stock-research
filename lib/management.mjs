// Part 3 management checks (MGMT-1, docs/ARCHITECTURE.md section 5g): what management did with the
// owners' money over the last 5 fiscal years, each against a fixed bar in config/mgmt.json. Shown
// only, never part of the verdict. Inputs are filed figures already built and checked (statements,
// Part 1's return on capital) and Tiingo daily prices; a check that cannot be made says why.
import {closeOn} from './prices.mjs';

const DAY = 864e5;
const na = reason => ({available: false, reason});
const r2 = v => Number(v.toFixed(2));
const near = (a, b, days) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * DAY;
const src = f => f.source ?? (f.calculation ? {derived: f.calculation} : undefined);
const inp = (name, f, extra = {}) => ({name, value: f.value, period: f.period, ...(src(f) ? {source: src(f)} : {}), ...extra});
const yr = end => `FY ${end.slice(0, 4)}`;

const fyOf = (L, line, end) => L[line]?.series.find(f => f.available && f.period.type === 'FY' && near(f.period.end, end, 3));
// A cash flow line filed only in years when it happens (dividends, buybacks, acquisitions,
// write-offs): a year with nothing filed counts as 0, and says so.
function fyOrZero(L, line, fy) {
  const f = fyOf(L, line, fy.period.end);
  if (f) return f;
  const ever = L[line]?.series.some(x => x.available);
  return {available: true, value: 0, period: fy.period, zero: true,
    calculation: {formula: ever ? `nothing filed for ${yr(fy.period.end)}, counted as 0` : 'never filed by this company, counted as 0', method: 'MGMT-1'}};
}

// The last N fiscal years (from net income), and the fiscal year end just before them.
function window(L, years) {
  const fys = L.net_income?.series.filter(f => f.available && f.period.type === 'FY') ?? [];
  const last = fys.slice(-years);
  if (last.length < years) return na(`Only ${last.length} fiscal years of net income are filed (${years} needed)`);
  if (!near(last[0].period.start, new Date(Date.parse(last.at(-1).period.end) - years * 365.25 * DAY).toISOString(), 25)) return na(`The last ${years} fiscal years of net income are not back to back`);
  const baseEnd = new Date(Date.parse(last[0].period.start) - DAY).toISOString().slice(0, 10);
  return {available: true, years: last, start: last[0].period.start, end: last.at(-1).period.end, base_end: baseEnd};
}

// Splits after a date, from Tiingo's split factors: a figure filed (or a price quoted) before a
// split is put on today's share basis. Undefined when there are no prices to read splits from.
// Only whole-number ratios count as splits (2 for 1, 3 for 2, 1 for 10): Tiingo also records spin-off
// price adjustments as split factors (Jacobs 1.197 in 2024, Lennar 1.033 in 2025), which change no
// share count. Those are listed as ignored.
const SPLIT_TOLERANCE = 0.001;
export function isSplitRatio(f) {
  for (const x of [f, 1 / f]) for (let d = 1; d <= 5; d++) { const n = Math.round(x * d); if (n >= 1 && Math.abs(x * d / n - 1) <= SPLIT_TOLERANCE) return true; }
  return false;
}
function splitTool(rows) {
  if (!rows?.length) return undefined;
  const all = rows.filter(r => r.split && r.split !== 1), splits = all.filter(r => isSplitRatio(r.split)), ignored = all.filter(r => !isSplitRatio(r.split));
  return {after: date => splits.filter(r => r.date > date).reduce((a, r) => a * r.split, 1), splits, ignored};
}
// Diluted share count for a fiscal year, on today's basis (multiplied by splits after it was filed).
function sharesToday(L, end, split) {
  const f = fyOf(L, 'diluted_shares', end);
  if (!f) return undefined;
  const k = split.after(f.source?.filed ?? f.period.end);
  return {value: f.value * k, fact: f, factor: k};
}
const closeToday = (prices, date, split) => { const r = closeOn(prices, date); return r ? {value: r.close / split.after(r.date), date: r.date, raw: r.close} : undefined; };

// M1: market value added, plus cash returned by buybacks, per dollar of profit kept (net income
// less dividends), over the window. Market value at a fiscal year end = close x diluted shares.
function valueKept(L, prices, split, w, cfg) {
  const bar = cfg.value_per_dollar_kept_min;
  const rule = `Each dollar of profit kept (net income less dividends) added at least $${bar} of market value, counting cash spent on buybacks, over the last ${cfg.years} fiscal years`;
  if (!split) return {...na('No price history, so market value cannot be measured'), rule};
  const s0 = sharesToday(L, w.base_end, split), s1 = sharesToday(L, w.end, split);
  if (!s0 || !s1) return {...na(`No diluted share count for ${yr(s0 ? w.end : w.base_end)}`), rule};
  const p0 = closeToday(prices, w.base_end, split), p1 = closeToday(prices, w.end, split);
  if (!p0 || !p1) return {...na(`No share price near ${p0 ? w.end : w.base_end}`), rule};
  const mc0 = p0.value * s0.value, mc1 = p1.value * s1.value;
  const ni = w.years, div = ni.map(f => fyOrZero(L, 'dividends_paid', f)), bb = ni.map(f => fyOrZero(L, 'buybacks', f));
  const sum = a => a.reduce((x, f) => x + f.value, 0);
  const kept = sum(ni) - sum(div), back = sum(bb);
  const inputs = [{name: `market value at ${w.base_end}`, value: Math.round(mc0), calculation: {formula: `close ${p0.date} x diluted shares ${yr(w.base_end)}`, method: 'MGMT-1'}},
    {name: `market value at ${w.end}`, value: Math.round(mc1), calculation: {formula: `close ${p1.date} x diluted shares ${yr(w.end)}`, method: 'MGMT-1'}},
    {name: 'net income, 5 years', value: sum(ni)}, {name: 'dividends paid, 5 years', value: sum(div)}, {name: 'buybacks, 5 years', value: back},
    ...ni.map(f => inp(`net income ${yr(f.period.end)}`, f)), ...div.map(f => inp(`dividends ${yr(f.period.end)}`, f)), ...bb.map(f => inp(`buybacks ${yr(f.period.end)}`, f))];
  if (!(kept > 0)) return {...na(`Net income less dividends over the ${cfg.years} years was not positive, so no profit was kept to judge`), rule, inputs};
  const v = (mc1 - mc0 + back) / kept;
  return {available: true, pass: v >= bar, ...(v >= bar ? {} : {failure: 'Kept profit added little value'}), value: r2(v), unit: 'dollars of value per dollar kept',
    note: `market value ${mc1 >= mc0 ? 'rose' : 'fell'} ${money(Math.abs(mc1 - mc0))}, buybacks ${money(back)}, profit kept ${money(kept)} (FY ${w.start.slice(0, 4)} to ${w.end.slice(0, 4)})`,
    rule, calculation: {formula: '(market value at end - market value at start + buybacks) / (net income - dividends); market value = close x diluted shares, both on today\'s share basis', method: cfg.version}, inputs};
}

// M2: extra after-tax operating income over the extra invested capital, first to last of the
// fiscal years Part 1 measures return on capital for (invested capital includes leases, P1-4).
function newCapital(part1, cfg) {
  const bar = cfg.new_capital_return_min_percent;
  const rule = `Extra after-tax operating income earned on the extra capital put in is at least ${bar}%, first to last of the last ${cfg.years} fiscal years`;
  const annual = part1?.metrics?.find(m => m.id === 'roic')?.annual ?? [];
  const a = annual[0], b = annual.at(-1);
  if (annual.length < cfg.years || !a?.available || !b?.available) return {...na(`Return on capital is not available for ${annual.length < cfg.years ? `${cfg.years} fiscal years` : `FY ${(!a?.available ? a : b)?.period?.end?.slice(0, 4) ?? '?'}`}: ${(!a?.available ? a : b)?.reason ?? 'not filed'}`), rule};
  const get = (f, n) => f.inputs.find(i => i.name === n)?.value;
  const n0 = get(a, 'nopat'), n1 = get(b, 'nopat'), c0 = get(a, 'average_invested_capital'), c1 = get(b, 'average_invested_capital');
  const inputs = [{name: `after-tax operating income ${yr(a.period.end)}`, value: n0}, {name: `after-tax operating income ${yr(b.period.end)}`, value: n1},
    {name: `average invested capital ${yr(a.period.end)}`, value: c0}, {name: `average invested capital ${yr(b.period.end)}`, value: c1}];
  const dn = n1 - n0, dc = c1 - c0;
  // Joshua (2026-12-19): earning more on less capital passes.
  if (!(dc > 0) && dn > 0) return {available: true, pass: true, no_ratio: true, unit: 'more income on less capital',
    note: `after-tax operating income up ${money(dn)} while invested capital ${dc === 0 ? 'was unchanged' : `fell ${money(-dc)}`}, ${yr(a.period.end)} to ${yr(b.period.end)}`,
    rule, calculation: {formula: 'invested capital did not grow and after-tax operating income rose: passes without a ratio', method: cfg.version}, inputs};
  // Joshua (2026-12-19): less (or no more) income on less (or no more) capital fails.
  if (!(dc > 0)) return {available: true, pass: false, no_ratio: true, failure: 'Less income on less capital', unit: 'less income on less capital',
    note: `after-tax operating income ${dn === 0 ? 'unchanged' : `down ${money(-dn)}`} while invested capital ${dc === 0 ? 'was unchanged' : `fell ${money(-dc)}`}, ${yr(a.period.end)} to ${yr(b.period.end)}`,
    rule, calculation: {formula: 'invested capital did not grow and after-tax operating income did not rise: fails without a ratio', method: cfg.version}, inputs};
  const v = dn / dc * 100;
  return {available: true, pass: v >= bar, ...(v >= bar ? {} : {failure: 'Low return on new capital'}), value: r2(v), unit: 'percent',
    note: `after-tax operating income ${dn >= 0 ? 'up' : 'down'} ${money(Math.abs(dn))} on ${money(dc)} more capital, ${yr(a.period.end)} to ${yr(b.period.end)}`,
    rule, calculation: {formula: '(after-tax operating income, last year - first year) / (average invested capital, last year - first year)', method: cfg.version}, inputs};
}

// M3: compound yearly change in the diluted share count over the window, on today's share basis.
function dilution(L, split, w, cfg) {
  const bar = cfg.dilution_max_percent_a_year;
  const rule = `Diluted share count grows no more than ${bar}% a year over the last ${cfg.years} fiscal years`;
  if (!split) return {...na('No price history, so stock splits cannot be accounted for'), rule};
  const s0 = sharesToday(L, w.base_end, split), s1 = sharesToday(L, w.end, split);
  if (!s0 || !s1) return {...na(`No diluted share count for ${yr(s0 ? w.end : w.base_end)}`), rule};
  const v = ((s1.value / s0.value) ** (1 / cfg.years) - 1) * 100;
  const k = [s0, s1].filter(s => s.factor !== 1);
  return {available: true, pass: r2(v) <= bar, ...(r2(v) <= bar ? {} : {failure: 'Owners diluted'}), value: r2(v), unit: 'percent a year',
    note: `${Math.round(s0.value).toLocaleString('en-US')} to ${Math.round(s1.value).toLocaleString('en-US')} shares${k.length ? ', adjusted for later stock splits' : ''}`,
    rule, calculation: {formula: `(diluted shares ${yr(w.end)} / diluted shares ${yr(w.base_end)})^(1/${cfg.years}) - 1; each count x stock splits after it was filed`, method: cfg.version},
    inputs: [inp(`diluted shares ${yr(w.base_end)}`, s0.fact, {split_factor: s0.factor}), inp(`diluted shares ${yr(w.end)}`, s1.fact, {split_factor: s1.factor})]};
}

// The dollars and shares of one year's buybacks, from the same tag pair (StockRepurchasedDuringPeriod
// Value and Shares, or the AndRetired pair). The latest filing of each may differ (a later 10-K can
// repeat one and not the other); the shares' own filing date sets their split basis. The cash flow line is not used for
// the price: it also counts shares withheld for employees' taxes, which overstates the price paid.
const family = c => c?.replace(/(Value|Shares)$/, '');
function repurchasePair(L, end) {
  const v = fyOf(L, 'buyback_value', end), s = fyOf(L, 'shares_repurchased', end);
  if (!L.buyback_value) return {reason: 'no tag for the dollar amount of shares bought back is approved yet'};
  if (!v || !s || !(s.value > 0) || !(v.value > 0)) return {reason: `no ${!s || !(s.value > 0) ? 'shares' : 'dollar amount'} bought back filed for ${yr(end)}`};
  if (family(v.source?.concept) !== family(s.source?.concept))
    return {reason: `the dollars (${v.source?.concept}) and shares (${s.source?.concept}) bought back in ${yr(end)} are not one filed pair`};
  return {value: v, shares: s};
}

// M4: in each year with buybacks, the average price paid (cash spent / shares bought) against the
// average daily close that year, both on today's share basis.
function buybacks(L, prices, split, w, cfg) {
  const need0 = cfg.buyback_years_needed;
  const rule = `Average price paid for buybacks at or below that year's average share price in at least ${need0} of the years with buybacks (all of them when there were fewer), over the last ${cfg.years} fiscal years`;
  if (!split) return {...na('No price history to compare buyback prices with'), rule};
  const years = w.years.map(f => ({fy: f, cash: fyOrZero(L, 'buybacks', f)})).filter(y => y.cash.value > 0);
  if (!years.length) return {...na(`No buybacks in the last ${cfg.years} fiscal years`), skipped: true, rule};
  const rows = years.map(({fy, cash}) => {
    const e = fy.period.end, p = repurchasePair(L, e);
    if (p.reason) return {end: e, cash: cash.value, reason: p.reason};
    const day = prices.rows.filter(r => r.date >= fy.period.start && r.date <= e);
    if (day.length < 200) return {end: e, cash: cash.value, reason: `only ${day.length} days of prices in ${yr(e)}`};
    const paid = p.value.value / (p.shares.value * split.after(p.shares.source?.filed ?? e)), avg = day.reduce((a, r) => a + r.close / split.after(r.date), 0) / day.length;
    return {end: e, cash: cash.value, spent: p.value.value, shares: p.shares.value, paid: r2(paid), average: r2(avg), pass: paid <= avg, source: [src(p.value), src(p.shares)]};
  });
  const known = rows.filter(r => r.pass !== undefined), good = known.filter(r => r.pass).length, unknown = rows.length - known.length;
  const need = Math.min(need0, rows.length);
  const inputs = rows.map(r => ({name: `${yr(r.end)} buybacks`, value: r.cash, ...(r.paid !== undefined ? {spent: r.spent, shares: r.shares, price_paid: r.paid, average_price: r.average, sources: r.source} : {reason: r.reason})}));
  const detail = rows.map(r => r.paid !== undefined ? `${yr(r.end)} paid $${r.paid} vs average $${r.average} ${r.pass ? '✓' : '✗'}` : `${yr(r.end)}: ${r.reason}`).join('\n');
  if (good < need && good + unknown >= need) return {...na(`Average price paid is known for ${known.length} of ${rows.length} buyback years, too few to decide`), rule, inputs, note: detail};
  const pass = good >= need;
  return {available: true, pass, ...(pass ? {} : {failure: 'Bought back at high prices'}), value: good, unit: `of ${rows.length} buyback years at or below the year's average price${unknown ? ` (${unknown} not available)` : ''}`,
    note: detail, rule, calculation: {formula: 'price paid = dollars of shares bought back / shares bought back (one filed tag pair); average price = mean daily close over the fiscal year; both on today\'s share basis', method: cfg.version}, inputs};
}

// M5: write-offs (investments, goodwill, other intangibles) against cash spent on acquisitions.
function writeOffs(L, w, cfg) {
  const bar = cfg.write_off_max_percent;
  const rule = `Write-offs of investments, goodwill and other intangibles are no more than ${bar}% of cash spent buying businesses, over the last ${cfg.years} fiscal years`;
  const parts = ['investment_write_downs', 'impairment_goodwill', 'impairment_intangibles'];
  const per = w.years.map(f => ({end: f.period.end, wd: parts.map(p => fyOrZero(L, p, f)), acq: fyOrZero(L, 'acquisitions', f)}));
  const W = per.reduce((a, y) => a + y.wd.reduce((b, f) => b + f.value, 0), 0), A = per.reduce((a, y) => a + y.acq.value, 0);
  const inputs = per.flatMap(y => [...y.wd.map((f, i) => inp(`${parts[i].replaceAll('_', ' ')} ${yr(y.end)}`, f)), inp(`acquisitions ${yr(y.end)}`, y.acq)]);
  const note = `written off ${money(W)}, spent on acquisitions ${money(A)} (FY ${w.start.slice(0, 4)} to ${w.end.slice(0, 4)})`;
  const calc = {formula: '(investment write-downs + goodwill write-offs + intangible write-offs) / cash paid for acquisitions', method: cfg.version};
  if (W === 0) return {available: true, pass: true, value: 0, unit: 'percent of acquisition spending', note: `nothing written off; spent on acquisitions ${money(A)}`, rule, calculation: calc, inputs};
  if (!(A > 0)) return {...na(`Written off ${money(W)}, but no cash was spent buying businesses in these years, so there is no spending to measure it against`), rule, inputs};
  const v = W / A * 100;
  return {available: true, pass: r2(v) <= bar, ...(r2(v) <= bar ? {} : {failure: 'Bets written off'}), value: r2(v), unit: 'percent of acquisition spending', note, rule, calculation: calc, inputs};
}

// M6: operating cash flow over net income, summed over the window.
function cashBacking(L, w, cfg) {
  const bar = cfg.cash_backing_min_ratio;
  const rule = `Operating cash flow is at least ${bar} times net income, added up over the last ${cfg.years} fiscal years`;
  const ocf = w.years.map(f => fyOf(L, 'operating_cash_flow', f.period.end));
  const miss = w.years.find((f, i) => !ocf[i]);
  if (miss) return {...na(`No operating cash flow filed for ${yr(miss.period.end)}`), rule};
  const n = w.years.reduce((a, f) => a + f.value, 0), c = ocf.reduce((a, f) => a + f.value, 0);
  const inputs = [...w.years.map(f => inp(`net income ${yr(f.period.end)}`, f)), ...ocf.map(f => inp(`operating cash flow ${yr(f.period.end)}`, f))];
  if (!(n > 0)) return {...na(`Net income over the ${cfg.years} years was not positive (${money(n)}), so there are no earnings to back`), rule, inputs};
  const v = c / n;
  return {available: true, pass: r2(v) >= bar, ...(r2(v) >= bar ? {} : {failure: 'Earnings not backed by cash'}), value: r2(v), unit: 'times net income',
    note: `operating cash flow ${money(c)}, net income ${money(n)} (FY ${w.start.slice(0, 4)} to ${w.end.slice(0, 4)})`,
    rule, calculation: {formula: 'sum of operating cash flow / sum of net income', method: cfg.version}, inputs};
}

function money(v) {
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(0)}M` : `${s}$${Math.round(a).toLocaleString('en-US')}`;
}

// statements, part1 (with annual ROIC), prices (checkPrices result), config/mgmt.json.
export function managementChecks({statements, part1, prices}, cfg) {
  const L = statements.lines, w = window(L, cfg.years);
  const ids = ['value_kept', 'new_capital', 'dilution', 'buybacks', 'write_offs', 'cash_backing'];
  if (!w.available) return {method: cfg.version, shown_only: true, checks: Object.fromEntries(ids.map(k => [k, na(w.reason)])), summary: 'not determined'};
  const split = splitTool(prices?.rows);
  const checks = {value_kept: valueKept(L, prices, split, w, cfg), new_capital: newCapital(part1, cfg), dilution: dilution(L, split, w, cfg),
    buybacks: buybacks(L, prices, split, w, cfg), write_offs: writeOffs(L, w, cfg), cash_backing: cashBacking(L, w, cfg)};
  const all = Object.values(checks), pass = all.filter(c => c.available && c.pass).length, fail = all.filter(c => c.available && !c.pass).length;
  const open = all.length - pass - fail;
  return {method: cfg.version, shown_only: true, window: {start: w.start, end: w.end}, checks,
    summary: `${pass} of ${all.length} pass${fail ? `, ${fail} fail` : ''}${open ? `, ${open} not determined` : ''}`,
    ...(split?.splits.length ? {splits: split.splits.map(r => ({date: r.date, factor: r.split}))} : {}),
    ...(split?.ignored.length ? {ignored_adjustments: split.ignored.map(r => ({date: r.date, factor: r.split}))} : {})};
}
