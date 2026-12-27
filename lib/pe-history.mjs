// Own-history P/E (VAL-2, Part 3 stage 1): the company's daily P/E over the last 5 years, using
// only what had been filed by each day, with its median and 25th to 75th percentile band.
//
// P/E on day d = price(d) / (net income over the 4 latest quarters filed by d / diluted shares of the
// latest of those quarters). Share counts are reported on the basis of their filing date, so both
// price and shares are put on today's basis with the stock splits in the price data: a split after
// the filing multiplies the shares, a split after day d divides the price. Days with zero or
// negative trailing earnings have no P/E and are counted, not hidden.
export const METHOD = 'VAL-2';
const DAY = 864e5;
const na = reason => ({available: false, reason});

// When a fact became public: its filing date, or for a derived quarter the latest filing behind it.
export function knownAt(f) {
  if (f.source?.filed) return f.source.first_filed ?? f.source.filed;
  const dates = (f.inputs ?? []).map(i => i?.first_filed ?? i?.filed ?? i?.source?.first_filed ?? i?.source?.filed).filter(Boolean).sort();
  return dates.at(-1);
}

// The filing the value itself was taken from (a later filing may restate a figure for a split, so
// a per-share figure's split basis is this date, not the date it first became public).
export function valueFiled(f) {
  if (f.source?.filed) return f.source.filed;
  return (f.inputs ?? []).map(i => i?.filed ?? i?.source?.filed).filter(Boolean).sort().at(-1);
}

export function percentile(sorted, p) {
  if (!sorted.length) return undefined;
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

const r2 = v => Number(v.toFixed(2));

// statements: buildStatements result. prices: checkPrices result. Returns the series and band.
// The one P/E shown for a company on every page: today's point of its own P/E history (VAL-2), or the
// VAL-1 ratio where that history cannot be built. site/app.js applies the same rule to the company page.
export function shownPe(company) {
  const own = company.part3?.own_pe;
  return own?.available ? own.current : company.valuation.pe_ttm;
}

export function peHistory(statements, prices, {ticker, shareClasses, years = 5} = {}) {
  const L = statements.lines;
  const o = shareClasses?.companies?.[statements.cik];
  const ratio = o ? o.traded_units_per_reported_share?.[ticker] : 1;
  if (!ratio) return na(`${ticker} is not in the share class table`);
  const basis = (o ? [].concat(o.share_basis) : ['diluted_shares']).find(b => L[b]?.series.some(f => f.available && f.period.type === 'Q')) ?? 'diluted_shares';
  if (!L[basis]) return na('No quarterly share counts filed, so per-share earnings cannot be rebuilt');
  const rows = prices.rows;
  if (!rows.length) return na('No prices');
  const splits = rows.filter(r => r.split && r.split !== 1).map(r => ({date: r.date, factor: r.split}));
  const after = d => splits.filter(s => s.date > d).reduce((a, s) => a * s.factor, 1);
  const ni = L.net_income.series.filter(f => f.available && f.period.type === 'Q').map(f => ({f, at: knownAt(f)})).filter(x => x.at);
  const sh = L[basis].series.filter(f => f.available && f.period.type === 'Q').map(f => ({f, at: knownAt(f), basis: valueFiled(f)})).filter(x => x.at && x.basis);
  // Where a quarter's share count is not in company facts (often the case with several share
  // classes), the shares implied by that quarter's net income / diluted EPS stand in.
  const eps = (L.eps_diluted?.series ?? []).filter(f => f.available && f.period.type === 'Q' && f.value !== 0);
  for (const e of eps) {
    if (sh.some(x => x.f.period.end === e.period.end)) continue;
    const n = L.net_income.series.find(f => f.available && f.period.type === 'Q' && f.period.end === e.period.end && f.period.start === e.period.start);
    if (!n) continue;
    const at = [knownAt(e), knownAt(n)].sort().at(-1);
    const vb = [valueFiled(e), valueFiled(n)].filter(Boolean).sort();
    if (vb[0] && after(vb[0]) !== after(vb.at(-1))) continue; // EPS and net income on different split bases
    sh.push({at, basis: vb.at(-1), implied: true, f: {available: true, value: n.value / e.value, unit: 'shares', period: e.period, calculation: {formula: 'net_income / eps_diluted (same quarter)', method: METHOD}, inputs: [n.source, e.source]}});
  }

  const last = rows.at(-1).date;
  const from = new Date(Date.parse(last) - years * 365.25 * DAY).toISOString().slice(0, 10);
  const points = [], gaps = {loss: 0, stale: 0, shares: 0};
  let lastInputs, lastGap;
  for (const r of rows) {
    if (r.date < from) continue;
    const known = ni.filter(x => x.at <= r.date).sort((a, b) => a.f.period.end.localeCompare(b.f.period.end));
    const q4 = known.slice(-4).map(x => x.f);
    const contiguous = q4.length === 4 && q4.every((f, i) => i === 0 || Math.abs((Date.parse(f.period.start) - Date.parse(q4[i - 1].period.end)) / DAY - 1) <= 3);
    if (!contiguous || Date.parse(r.date) - Date.parse(q4[3].period.end) > 200 * DAY) { gaps.stale++; lastGap = 'stale'; continue; }
    const s = sh.filter(x => x.at <= r.date && x.f.period.end >= q4[0].period.start && x.f.period.end <= q4[3].period.end).sort((a, b) => a.f.period.end.localeCompare(b.f.period.end)).at(-1);
    if (!s) { gaps.shares++; lastGap = 'shares'; continue; }
    const income = q4.reduce((a, f) => a + f.value, 0);
    if (!(income > 0)) { gaps.loss++; lastGap = 'loss'; continue; }
    const shares = s.f.value * after(s.basis) * ratio, price = r.close / after(r.date);
    const pe = price / (income / shares);
    points.push([r.date, r2(pe)]); lastGap = undefined;
    lastInputs = {date: r.date, close: r.close, price_today_basis: r2(price), net_income_ttm: income, quarters: q4.map(f => ({period: f.period, value: f.value, filed: knownAt(f), ...(f.source ? {source: f.source} : {calculation: f.calculation})})),
      shares: {line: basis, implied: !!s.implied, calculation: s.f.calculation, reported: s.f.value, filed: s.at, period: s.f.period, value_filed: s.basis, split_factor_since_filing: after(s.basis), traded_units_per_reported_share: ratio, today_basis: shares, source: s.f.source}};
  }
  const total = points.length + gaps.loss + gaps.stale + gaps.shares;
  const today = rows.at(-1).date;
  if (points.length < 250) return na(gaps.shares === total ? 'No share count or diluted EPS is filed for the quarters of the last 5 years (company facts leave out figures reported per share class), so per-share earnings cannot be rebuilt' : `Only ${points.length} trading days in the last ${years} years have a P/E (${gaps.loss} with losses, ${gaps.stale} without 4 recent quarters filed, ${gaps.shares} without a share count)`);
  const sorted = points.map(p => p[1]).sort((a, b) => a - b);
  const [p25, median, p75] = [0.25, 0.5, 0.75].map(p => r2(percentile(sorted, p)));
  const current = points.at(-1)[1];
  const currentOk = points.at(-1)[0] === today;
  const rank = r2(sorted.filter(v => v <= current).length / sorted.length * 100);
  const formula = 'price / (net income over the latest 4 filed quarters / diluted shares of the latest of them), price and shares on today\'s split basis';
  // Weekly points before the last year keep the page light; the band uses every day.
  const cut = new Date(Date.parse(last) - 365.25 * DAY).toISOString().slice(0, 10);
  let week;
  const chart = points.filter(p => { if (p[0] >= cut) return true; const w = Math.floor(Date.parse(p[0]) / (7 * DAY)); if (w === week) return false; week = w; return true; });
  const period = {start: points[0][0], end: points.at(-1)[0]};
  const calc = (f, inputs) => ({calculation: {formula: f, method: METHOD}, period, inputs});
  return {
    available: true, method: METHOD, formula, last_day: today, share_basis: basis, splits: splits.filter(x => x.date >= from), days: total, days_with_pe: points.length, days_without: gaps, chart,
    current: !currentOk ? {available: false, ...(lastGap === 'loss' ? {loss: true} : {}), reason: lastGap === 'loss' ? `No P/E on ${today}: earnings over the latest 4 filed quarters are a loss` : `No P/E on ${today}: not enough filed data`} : {available: true, value: current, unit: 'ratio', period: {end: lastInputs.date}, calculation: {formula, method: METHOD},
      inputs: [{name: `close ${lastInputs.date}`, value: lastInputs.close, source: {publisher: 'Tiingo', date: lastInputs.date}},
        ...lastInputs.quarters.map(q => ({name: `net income ${q.period.start} to ${q.period.end} (filed ${q.filed})`, value: q.value, period: q.period, ...(q.source ? {source: q.source} : {calculation: q.calculation})})),
        {name: `${lastInputs.shares.implied ? 'shares implied by net income / diluted EPS' : basis} for the quarter ending ${lastInputs.shares.period.end} x ${lastInputs.shares.split_factor_since_filing} (splits since filing) x ${ratio}`, value: lastInputs.shares.today_basis, ...(lastInputs.shares.source ? {source: lastInputs.shares.source} : {calculation: lastInputs.shares.calculation})}]},
    median: {available: true, value: median, unit: 'ratio', ...calc(`median of ${points.length} daily P/E values`, [])},
    p25: {available: true, value: p25, unit: 'ratio', ...calc('25th percentile of daily P/E', [])},
    p75: {available: true, value: p75, unit: 'ratio', ...calc('75th percentile of daily P/E', [])},
    rank: !currentOk ? {available: false, reason: 'No P/E today'} : {available: true, value: rank, unit: 'percent', ...calc('share of the 5-year daily P/E values at or below today\'s', [{name: 'current P/E', value: current}, {name: 'days', value: points.length}])},
    note: `${gaps.loss} days with zero or negative trailing earnings and ${gaps.stale + gaps.shares} days without enough filed data have no P/E and are left out.`,
  };
}
