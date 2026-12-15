// Valuation VAL-1 (docs/ARCHITECTURE.md section 5): ratios from filed facts and a price, each with
// its formula and inputs. No price targets or forecasts.
import {closeOn} from './prices.mjs';
import {macroSeries} from './backdrop.mjs';

export const METHOD = 'VAL-1';
const na = reason => ({available: false, reason});
const input = (name, f) => ({name, value: f.value, ...(f.period ? {period: f.period} : {}), ...(f.source ? {source: f.source} : {}), ...(f.calculation ? {calculation: f.calculation} : {})});
const fact = (value, unit, formula, inputs, extra = {}) => ({available: true, value: unit === 'USD' || unit === 'shares' ? value : Number(value.toFixed(4)), unit, calculation: {formula, method: METHOD}, inputs, ...extra});

// Shares in units of the traded ticker. Default: cover-page shares (classes summed). SC-1 override:
// a reported basis converted by a fixed ratio (Berkshire reports Class A equivalents).
export function tradedShares(statements, ticker, shareClasses, cover) {
  const o = shareClasses?.companies?.[statements.cik];
  const recent = cover?.available && cover.classes.every(c => !statements.cutoff || !c.date || Date.parse(c.date) >= Date.parse(statements.cutoff) - 200 * 864e5);
  const coverInput = {name: 'cover-page shares by class', value: cover?.classes?.reduce((a, c) => a + c.value, 0), source: cover?.source,
    note: cover?.classes?.map(c => `${c.member}: ${c.value.toLocaleString('en-US')}`).join('; ')};
  if (recent) {
    const ratios = o?.cover_class_ratios?.[ticker];
    if (ratios && cover.classes.every(c => ratios[c.member] !== undefined)) {
      const v = cover.classes.reduce((a, c) => a + c.value * ratios[c.member], 0);
      return fact(v, 'shares', `sum of cover-page shares by class x units of ${ticker} per share (${shareClasses.version}: ${o.source})`, [coverInput], {period: {end: cover.classes[0].date}});
    }
    if (!o) return fact(coverInput.value, 'shares', cover.classes.length > 1 ? `sum of ${cover.classes.length} share classes on the cover page` : 'cover-page shares outstanding', [coverInput], {period: {end: cover.classes[0].date}});
  }
  if (o) {
    const ratio = o.traded_units_per_reported_share?.[ticker];
    if (!ratio) return na(`${ticker} is not in the ${shareClasses.version} share class table for ${o.name}`);
    for (const basis of [].concat(o.share_basis)) {
      const base = basis === 'implied_from_eps' ? impliedShares(statements) : recentAverage(statements, basis);
      if (base) return fact(base.value * ratio, 'shares', `${basis} x ${ratio} (${shareClasses.version}: ${o.source})`, [input(basis, base)]);
    }
    return na(`No recent ${[].concat(o.share_basis).join(' or ')} filed`);
  }
  const s = statements.lines.shares_outstanding.latest;
  if (s.available) return {...s, unit: 'shares'};
  // Company facts leave out cover-page counts reported per share class (Alphabet), so fall back to
  // the latest quarter's weighted average diluted shares, which covers all classes.
  const d = recentAverage(statements, 'diluted_shares');
  return d ? {...d, unit: 'shares', note: 'Weighted average diluted shares for the latest quarter: the cover-page share count is not in SEC company facts (usual with several share classes)'}
    : na(s.reason ?? 'No shares outstanding filed');
}

// Shares implied by net income / EPS for the latest period that has both (Berkshire tags no share
// count, but reports net earnings per average equivalent Class A share).
function impliedShares(statements) {
  const L = statements.lines, eps = L.eps_diluted.series.filter(f => f.available && f.value !== 0);
  for (const e of [...eps].reverse()) {
    const ni = L.net_income.series.find(f => f.available && f.period.type === e.period.type && f.period.end === e.period.end && f.period.start === e.period.start);
    if (!ni) continue;
    if (statements.cutoff && Date.parse(e.period.end) < Date.parse(statements.cutoff) - 200 * 864e5) return undefined;
    return {available: true, value: ni.value / e.value, unit: 'shares', period: e.period, calculation: {formula: 'net_income / eps (same period)', method: METHOD}, inputs: [input('net_income', ni), input('eps', e)]};
  }
  return undefined;
}

// Latest quarterly (else annual) weighted average share count, if recent enough to use.
function recentAverage(statements, line) {
  const l = statements.lines[line];
  if (!l || !l.ttm?.available && /days before the cutoff/.test(l.ttm?.reason ?? '')) return undefined;
  const q = l.series.filter(f => f.available && f.period.type === 'Q').at(-1), y = l.series.filter(f => f.available && f.period.type === 'FY').at(-1);
  const pick = [q, y].filter(Boolean).sort((a, b) => b.period.end.localeCompare(a.period.end))[0];
  return pick && statements.cutoff && Date.parse(pick.period.end) >= Date.parse(statements.cutoff) - 200 * 864e5 ? pick : (statements.cutoff ? undefined : pick);
}

export function valuation({statements, price, ticker, sector, shareClasses, macro, prices, cover}) {
  const L = statements.lines, out = {method: METHOD};
  if (!price?.available) {
    for (const k of ['market_cap', 'enterprise_value', 'pe_ttm', 'ev_ebit_ttm', 'ev_sales_ttm', 'fcf_yield_ttm', 'pb', 'dividend_yield_ttm', 'earnings_yield_spread']) out[k] = na(price?.reason ?? 'No price');
    return out;
  }
  const shares = tradedShares(statements, ticker, shareClasses, cover);
  const p = {name: 'price', value: price.close, period: {end: price.date}, source: price.source};
  out.market_cap = shares.available ? fact(price.close * shares.value, 'USD', 'price x shares', [p, input('shares', shares)]) : na(shares.reason);
  const mc = out.market_cap;
  const ttm = k => L[k].ttm, bal = k => L[k].latest;

  // Enterprise value: market cap + debt - cash. Not meaningful where debt is the business.
  if (!mc.available) out.enterprise_value = na(mc.reason);
  else if (sector?.id === 'money') out.enterprise_value = na('Enterprise value is not meaningful for financial companies');
  else {
    let debtParts = ['debt_current', 'commercial_paper', 'debt_noncurrent'].map(k => [k, bal(k)]).filter(([, f]) => f.available);
    if (!debtParts.length && bal('debt_total')?.available) debtParts = [['debt_total', bal('debt_total')]];
    const cashParts = ['cash', 'short_investments'].map(k => [k, bal(k)]).filter(([, f]) => f.available);
    if (!bal('cash').available) out.enterprise_value = na(`Cash: ${bal('cash').reason ?? 'not filed'}`);
    else {
      const debt = debtParts.reduce((a, [, f]) => a + f.value, 0), cash = cashParts.reduce((a, [, f]) => a + f.value, 0);
      out.enterprise_value = fact(mc.value + debt - cash, 'USD', 'market_cap + ' + (debtParts.map(([k]) => k).join(' + ') || '0 debt filed') + ' - ' + cashParts.map(([k]) => k).join(' - '),
        [input('market_cap', mc), ...debtParts.map(([k, f]) => input(k, f)), ...cashParts.map(([k, f]) => input(k, f))],
        debtParts.length ? {} : {note: 'No debt lines filed; treated as zero'});
    }
  }
  const ratio = (key, num, den, formula, positive) => {
    if (!num.available) return out[key] = na(num.reason);
    if (!den.available) return out[key] = na(den.reason);
    if (positive && den.value <= 0) return out[key] = {...na(`${positive} is a loss, so there is no meaningful ratio`), loss: true};
    out[key] = fact(num.value / den.value, 'ratio', formula, [input(formula.split(' / ')[0], num), input(formula.split(' / ')[1], den)]);
  };
  ratio('pe_ttm', mc, ttm('net_income'), 'market_cap / net_income_ttm', 'Net income over the last twelve months');
  ratio('ev_ebit_ttm', out.enterprise_value, ttm('operating_income'), 'enterprise_value / operating_income_ttm', 'Operating income over the last twelve months');
  ratio('ev_sales_ttm', out.enterprise_value, ttm('revenue'), 'enterprise_value / revenue_ttm', 'Revenue');
  ratio('pb', mc, bal('equity'), 'market_cap / equity', 'Equity');

  const ocf = ttm('operating_cash_flow'), capex = ttm('capex');
  out.fcf_yield_ttm = !mc.available ? na(mc.reason) : !ocf.available ? na(ocf.reason) : !capex.available ? na(capex.reason)
    : fact((ocf.value - capex.value) / mc.value * 100, 'percent', '(operating_cash_flow_ttm - capex_ttm) / market_cap', [input('operating_cash_flow_ttm', ocf), input('capex_ttm', capex), input('market_cap', mc)]);
  const div = ttm('dividends_paid');
  out.dividend_yield_ttm = !mc.available ? na(mc.reason) : !div.available ? na('No dividend payments filed')
    : fact(div.value / mc.value * 100, 'percent', 'dividends_paid_ttm / market_cap', [input('dividends_paid_ttm', div), input('market_cap', mc)]);

  // Earnings yield against the 10-year Treasury yields in the macro snapshot (cited by series id).
  const ni = ttm('net_income');
  if (!mc.available || !ni.available) out.earnings_yield_spread = na(!mc.available ? mc.reason : ni.reason);
  else {
    const ey = ni.value / mc.value * 100;
    const vs = id => { const y = macroSeries(macro, id); return y.available ? fact(ey - y.value, 'percentage points', `earnings_yield - ${y.name}`, [{name: 'earnings_yield', value: Number(ey.toFixed(4)), calculation: {formula: 'net_income_ttm / market_cap', method: METHOD}}, {name: y.name, value: y.value, period: {end: y.reference}, source: y.source}]) : na(y.reason); };
    out.earnings_yield_spread = {available: true, earnings_yield: fact(ey, 'percent', 'net_income_ttm / market_cap', [input('net_income_ttm', ni), input('market_cap', mc)]),
      vs_10y_nominal: vs('A-R1.10y'), vs_10y_real: vs('A-R3.10y')};
  }
  out.history = prices ? history(statements, prices, ticker, shareClasses) : na('No price history');
  return out;
}

// P/E and P/S at each fiscal year end (close on the year-end date / per-share figures), for a band.
function history(statements, prices, ticker, shareClasses) {
  const o = shareClasses?.companies?.[statements.cik];
  const ratio = o ? o.traded_units_per_reported_share?.[ticker] : 1;
  if (!ratio) return na('Share class not in the table');
  const eps = statements.lines.eps_diluted.series.filter(f => f.available && f.period.type === 'FY');
  const rev = statements.lines.revenue.series.filter(f => f.available && f.period.type === 'FY');
  const sh = statements.lines.diluted_shares.series.filter(f => f.available && f.period.type === 'FY');
  const points = [];
  for (const e of eps) {
    const c = closeOn(prices, e.period.end);
    if (!c) continue;
    const perShare = e.value / ratio;
    const r = rev.find(f => f.period.end === e.period.end), s = sh.find(f => f.period.end === e.period.end);
    points.push({end: e.period.end, close: c.close,
      ...(perShare > 0 ? {pe: Number((c.close / perShare).toFixed(2))} : {}),
      ...(r && s ? {ps: Number((c.close * s.value * ratio / r.value).toFixed(2))} : {}),
      sources: [e.source, ...(r ? [r.source] : []), ...(s ? [s.source] : [])]});
  }
  if (!points.length) return na('No fiscal years with both diluted EPS and a price');
  const band = k => { const v = points.map(p => p[k]).filter(x => x !== undefined).sort((a, b) => a - b); return v.length ? {min: v[0], median: v[Math.floor((v.length - 1) / 2)], max: v.at(-1), years: v.length} : na(`No fiscal years with a positive ${k}`); };
  return {available: true, method: METHOD, note: 'Close on the fiscal year end date over diluted EPS and revenue per diluted share for that year', points, pe: band('pe'), ps: band('ps')};
}
