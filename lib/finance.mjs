// FIN-1 (config/fin.json): finance companies (Fama-French 12 group 11, Money) get no Buffett-style
// checks; instead a descriptive panel of book value per share, return on equity and price to book,
// built only from lines already read for every company (equity, net income, EPS, shares).
const na = reason => ({available: false, reason});
const r2 = v => Number(v.toFixed(2));
const DAY = 864e5;
const ref = f => f.source ?? (f.calculation ? {derived: f.calculation} : undefined);
const inp = (name, f) => ({name, value: f.value, ...(f.period ? {period: f.period} : {}), ...(ref(f) ? {source: ref(f)} : {})});
const near = (a, b, days = 3) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * DAY;

export const isFinance = (sector, cfg) => !!cfg && sector?.id === cfg.sector_id;

// Units of the traded ticker per reported share (Berkshire reports Class A equivalents; SC table).
function tradedRatio(cik, ticker, shareClasses) {
  const o = shareClasses?.companies?.[cik];
  return o ? o.traded_units_per_reported_share?.[ticker] : 1;
}

// Shares for a fiscal year, in reported units: weighted average diluted shares, else net income /
// diluted EPS for the same year (Berkshire files EPS but not always a share count).
function fyShares(L, fy) {
  const d = L.diluted_shares?.series.find(f => f.available && f.period.type === 'FY' && f.period.end === fy.period.end);
  if (d) return {value: d.value, inputs: [inp('weighted average diluted shares', d)], how: 'weighted average diluted shares'};
  const e = L.eps_diluted?.series.find(f => f.available && f.period.type === 'FY' && f.period.end === fy.period.end && f.value !== 0);
  if (e && fy.value !== 0) return {value: fy.value / e.value, inputs: [inp('net income', fy), inp('diluted EPS', e)], how: 'net income / diluted EPS'};
  return undefined;
}

// Common equity at a balance-sheet date: equity less preferred stock. A company that never files
// preferred stock counts as having none; one that files it, but not at this date, is unavailable
// rather than guessed (the same rule as operating leases in P1-4).
function commonEquity(L, eq, method) {
  if (!eq) return undefined;
  const pref = (L.preferred_stock?.series ?? []).filter(f => f.available && f.period.type === 'I');
  if (!pref.length) return {...eq, calculation: {formula: 'equity (no preferred stock filed in any period)', method}, inputs: [inp('equity', eq)]};
  const p = pref.find(f => near(f.period.end, eq.period.end));
  if (!p) return {available: false, reason: `Preferred stock not filed at ${eq.period.end}`, period: eq.period};
  return {available: true, value: eq.value - p.value, unit: 'USD', period: eq.period, calculation: {formula: 'equity - preferred stock', method}, inputs: [inp('equity', eq), inp('preferred stock', p)]};
}

export function financePanel({statements, valuation, ticker, shareClasses}, cfg) {
  const L = statements.lines, Y = cfg.years, method = cfg.version;
  const eqSeries = (L.equity?.series ?? []).filter(f => f.available && f.period.type === 'I');
  const eqAt = end => commonEquity(L, eqSeries.find(f => near(f.period.end, end)), method);
  const fys = (L.net_income?.series ?? []).filter(f => f.available && f.period.type === 'FY').slice(-Y);
  const ratio = tradedRatio(statements.cik, ticker, shareClasses);

  // Return on equity per fiscal year: net income / average of opening and closing equity.
  const roeYears = fys.map(ni => {
    const close = eqAt(ni.period.end), open = eqAt(ni.period.start ? new Date(Date.parse(ni.period.start) - DAY).toISOString().slice(0, 10) : '');
    if (!close || !open) return {end: ni.period.end, ...na(`Equity not filed at both ends of the fiscal year ending ${ni.period.end}`)};
    if (!close.available || !open.available) return {end: ni.period.end, ...na((close.available ? open : close).reason)};
    const avg = (open.value + close.value) / 2;
    if (!(avg > 0)) return {end: ni.period.end, ...na('Common equity is not positive')};
    return {end: ni.period.end, available: true, value: r2(ni.value / avg * 100), unit: 'percent', period: ni.period,
      calculation: {formula: 'net_income / average(opening common equity, closing common equity)', method}, inputs: [inp('net income', ni), inp('opening common equity', open), inp('closing common equity', close)]};
  });
  const roeOk = roeYears.filter(r => r.available);
  const roe = !roeOk.length ? na(fys.length ? roeYears[0]?.reason ?? 'No fiscal years with equity at both ends' : 'No fiscal years of net income filed')
    : {available: true, value: r2(roeOk.reduce((a, r) => a + r.value, 0) / roeOk.length), unit: 'percent', years: roeOk.length,
      from: roeOk[0].end, to: roeOk.at(-1).end, calculation: {formula: `plain average of the yearly returns on equity over the last ${Y} fiscal years`, method},
      inputs: roeOk.map(r => ({name: `ROE FY ${r.end}`, value: r.value, unit: 'percent'})), series: roeYears};

  // Latest return on equity: net income over the last four quarters / latest equity.
  const niT = L.net_income?.ttm, eqL = L.equity?.latest?.available ? commonEquity(L, L.equity.latest, method) : L.equity?.latest;
  const roeTtm = !niT?.available ? na(niT?.reason ?? 'No trailing net income') : !eqL?.available ? na(eqL?.reason ?? 'No equity filed') : !(eqL.value > 0) ? na('Common equity is not positive')
    : {available: true, value: r2(niT.value / eqL.value * 100), unit: 'percent', calculation: {formula: 'net_income_ttm / latest common equity', method}, inputs: [inp('net income (TTM)', niT), inp('common equity (latest)', eqL)]};

  // Book value per share now: latest equity / shares used for market cap (already in traded units).
  const mc = valuation?.market_cap, sh = mc?.available ? mc.inputs.find(i => i.name === 'shares') : undefined;
  const bvps = !eqL?.available ? na(eqL?.reason ?? 'No equity filed') : !sh ? na(mc?.reason ?? 'No share count')
    : {available: true, value: r2(eqL.value / sh.value), unit: 'USD/shares', calculation: {formula: 'latest common equity / shares outstanding (as used for market cap)', method}, inputs: [inp('common equity (latest)', eqL), sh]};

  // Book value per share at each fiscal year end, and its compound growth over the years filed.
  const bvYears = !ratio ? [] : fys.map(ni => {
    const eq = eqAt(ni.period.end), s = fyShares(L, ni);
    if (!eq) return {end: ni.period.end, ...na(`No equity filed at ${ni.period.end}`)};
    if (!eq.available) return {end: ni.period.end, ...na(eq.reason)};
    if (!s || !(s.value > 0)) return {end: ni.period.end, ...na(`No diluted share count or diluted EPS filed for the fiscal year ending ${ni.period.end}`)};
    return {end: ni.period.end, available: true, value: r2(eq.value / (s.value * ratio)), unit: 'USD/shares', period: {end: ni.period.end, type: 'I'},
      calculation: {formula: `common equity at year end / (${s.how}${ratio !== 1 ? ` x ${ratio} ${ticker} per reported share` : ''})`, method}, inputs: [inp('common equity', eq), ...s.inputs]};
  });
  const bvOk = bvYears.filter(b => b.available), a = bvOk[0], b = bvOk.at(-1);
  const yrs = a && b ? (Date.parse(b.end) - Date.parse(a.end)) / (365.25 * DAY) : 0;
  const bvGrowth = !ratio ? na(`${ticker} is not in the share class table`) : bvOk.length < 2 || yrs < 1 ? na(`Book value per share is available for ${bvOk.length} of the last ${Y} fiscal year ends, too few for a growth rate${bvYears.find(x => !x.available) ? ` (${bvYears.find(x => !x.available).reason})` : ''}`)
    : !(a.value > 0) ? na('Book value per share was not positive at the start')
    : {available: true, value: r2(((b.value / a.value) ** (1 / Math.round(yrs)) - 1) * 100), unit: 'percent a year', period: {start: a.end, end: b.end},
      calculation: {formula: `(book value per share FY ${b.end.slice(0, 4)} / FY ${a.end.slice(0, 4)})^(1/${Math.round(yrs)}) - 1`, method},
      inputs: [{name: `book value per share FY ${a.end}`, value: a.value}, {name: `book value per share FY ${b.end}`, value: b.value}], series: bvYears};

  return {method, covered: false, reason: cfg.not_covered, gains_note: cfg.gains_note,
    book_value_per_share: bvps, book_value_growth: bvGrowth, roe_ttm: roeTtm, roe_average: roe,
    price_to_book: !mc?.available ? na(mc?.reason ?? 'No market value') : !eqL?.available ? na(eqL?.reason ?? 'No equity filed') : !(eqL.value > 0) ? na('Common equity is not positive')
      : {available: true, value: Number((mc.value / eqL.value).toFixed(4)), unit: 'ratio', calculation: {formula: 'market_cap / latest common equity', method}, inputs: [inp('market cap', mc), inp('common equity (latest)', eqL)]}};
}
