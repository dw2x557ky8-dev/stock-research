// Part 3 stage 2 (VAL-4): Buffett-style checks. Durability, owner earnings, earnings yield against
// the 10-year Treasury, a conservative value range and fixed verdict words (config/val4.json).
// Inputs are figures already built and checked elsewhere (statements, Part 1, VAL-1, the macro
// snapshot); anything missing makes its check unavailable with the reason, never a guess.
import {macroSeries} from './backdrop.mjs';

const na = reason => ({available: false, reason});
const r2 = v => Number(v.toFixed(2));
const DAY = 864e5;

function fyRatio(L, num, den, years) {
  const fy = L[den].series.filter(f => f.available && f.period.type === 'FY').slice(-years);
  return fy.map(d => {
    const n = L[num].series.find(f => f.available && f.period.type === 'FY' && f.period.end === d.period.end);
    return n && d.value > 0 ? {end: d.period.end, value: r2(n.value / d.value * 100)} : {end: d.period.end, missing: true};
  });
}

export function durability(L, part1, cfg) {
  const d = cfg.durability, y = cfg.years;
  const roicM = part1?.metrics?.find(m => m.id === 'roic');
  const years = (roicM?.annual ?? []).filter(f => f.available);
  // Decided as soon as the filed years settle it: enough years above the bar pass, too many at or
  // below it fail, whatever the missing years would have been. Otherwise unavailable.
  const above = years.filter(f => f.value > d.roic_min_percent).length, below = years.length - above;
  const settled = above >= d.roic_years_needed || below > y - d.roic_years_needed;
  const roic = !settled ? na(`Return on invested capital is available for ${years.length} of the last ${y} fiscal years, too few to decide`)
    : {available: true, pass: above >= d.roic_years_needed, value: above, unit: `of ${y} years above ${d.roic_min_percent}%${years.length < y ? ` (${y - years.length} not available)` : ''}`,
      rule: `Return on invested capital above ${d.roic_min_percent}% in at least ${d.roic_years_needed} of the last ${y} fiscal years`,
      inputs: years.map(f => ({name: `ROIC FY ${f.period.end}`, value: f.value}))};
  const gm = fyRatio(L, 'gross_profit', 'revenue', y);
  const gmOk = gm.filter(g => !g.missing);
  const margins = gmOk.length < y ? na(gm.length < y ? `Only ${gm.length} fiscal years of revenue` : 'Gross profit is not filed for every one of the last 5 fiscal years (banks and insurers do not report it)')
    : (() => { const range = r2(Math.max(...gmOk.map(g => g.value)) - Math.min(...gmOk.map(g => g.value)));
      return {available: true, pass: range <= d.gross_margin_max_range_points, value: range, unit: 'percentage points from lowest to highest year',
        rule: `Gross margin stays within ${d.gross_margin_max_range_points} percentage points over the last ${y} fiscal years`,
        inputs: gmOk.map(g => ({name: `gross margin FY ${g.end}`, value: g.value, unit: 'percent'}))}; })();
  const debtM = part1?.metrics?.find(m => m.id === 'debt')?.latest, fcfM = part1?.metrics?.find(m => m.id === 'free_cash_flow')?.latest;
  const debt = !debtM?.available ? na(`Debt: ${debtM?.reason ?? 'not available'}`) : !fcfM?.available ? na(`Free cash flow: ${fcfM?.reason ?? 'not available'}`)
    : (() => { const yrs = debtM.value === 0 ? 0 : fcfM.value > 0 ? r2(debtM.value / fcfM.value) : Infinity;
      return {available: true, pass: yrs <= d.debt_max_years_of_fcf, ...(Number.isFinite(yrs) ? {value: yrs} : {}), unit: 'years of free cash flow to repay debt',
        ...(Number.isFinite(yrs) ? {} : {note: 'Free cash flow is not positive while there is debt'}),
        rule: `Debt repayable from at most ${d.debt_max_years_of_fcf} years of free cash flow (trailing twelve months)`,
        inputs: [{name: 'debt (latest quarter)', value: debtM.value, period: debtM.period}, {name: 'free cash flow (TTM)', value: fcfM.value, period: fcfM.period}]}; })();
  const checks = {roic, margins, debt};
  const all = Object.values(checks);
  const durable = all.every(c => c.available) ? all.every(c => c.pass) : all.some(c => c.available && !c.pass) ? false : null;
  const state = durable === true ? 'durable' : durable === false ? 'not durable' : 'durability not determined';
  return {checks, state, summary: state};
}

export function ownerEarnings(L) {
  const ni = L.net_income.ttm, da = L.depreciation?.ttm, cx = L.capex?.ttm;
  for (const [n, f] of [['net income', ni], ['depreciation and amortization', da], ['capital spending', cx]]) if (!f?.available) return na(`No trailing ${n}: ${f?.reason ?? 'not filed'}`);
  return {available: true, value: ni.value + da.value - cx.value, unit: 'USD', calculation: {formula: 'net_income_ttm + depreciation_ttm - capex_ttm', method: 'VAL-4.1'},
    inputs: [{name: 'net income (TTM)', value: ni.value, period: ni.period}, {name: 'depreciation and amortization (TTM)', value: da.value, period: da.period}, {name: 'capital spending (TTM)', value: cx.value, period: cx.period}]};
}

// statements, part1, valuation (VAL-1), price (latest), macro snapshot, config.
export function buffettChecks({statements, part1, valuation, price, macro, longRun}, cfg) {
  const L = statements.lines, v = cfg.value, Y = cfg.long_run?.stage_years ?? 10;
  const dur = durability(L, part1, cfg);
  const oe = ownerEarnings(L);
  const mc = valuation?.market_cap;
  const ten = macroSeries(macro, 'A-R1.10y');
  const tenFact = ten.available ? {available: true, name: ten.name, value: ten.value, period: {end: ten.reference}, source: ten.source} : undefined;
  const oeYield = !oe.available ? na(oe.reason) : !mc?.available ? na(mc?.reason ?? 'No market value') : (() => {
    const y = oe.value / mc.value * 100;
    return {available: true, value: r2(y), unit: 'percent', calculation: {formula: 'owner_earnings_ttm / market_cap', method: cfg.version}, inputs: [{name: 'owner earnings (TTM)', value: oe.value}, {name: 'market cap', value: mc.value}],
      vs_10y: ten.available ? {available: true, value: r2(y - ten.value), unit: 'percentage points', calculation: {formula: 'owner earnings yield - 10-year Treasury', method: cfg.version}, inputs: [tenFact]} : na(ten.reason)};
  })();

  const rev = part1?.metrics?.find(m => m.id === 'revenue')?.cagr5;
  const lr = longRun ?? na('No long-run growth rate loaded');
  const growth = !rev?.available ? na(`Company growth: ${rev?.reason ?? 'no 5-year revenue growth'}`)
    : !lr.available ? na(`Long-run growth: ${lr.reason}`)
    : (() => {
      const cap = cfg.value.start_growth_cap_percent, start = Math.min(rev.value, cap), capped = rev.value > cap;
      return {available: true, value: r2(start), unit: 'percent a year', company_value: r2(rev.value), cap, capped, long_run: lr, stage_years: Y,
        calculation: {formula: `year 1 at ${capped ? `${cap}% (5-year revenue growth of ${r2(rev.value)}%, capped at ${cap}%)` : `${r2(rev.value)}% (5-year revenue growth)`}, fading in a straight line to ${lr.value}% by year ${Y}, then ${lr.value}% forever`, method: cfg.version},
        inputs: [{name: 'revenue 5-year compound growth', value: rev.value, period: rev.period}, {name: 'starting growth cap', value: cap, unit: 'percent a year'}, {name: lr.name, value: lr.value, period: lr.period, source: lr.source}]};
    })();
  let range;
  if (!oe.available) range = na(oe.reason);
  else if (!(oe.value > 0)) range = na('Owner earnings are not positive, so there is no earnings power to value');
  else if (!growth.available) range = na(growth.reason);
  else if (!ten.available) range = na(`10-year Treasury: ${ten.reason}`);
  else if (!mc?.available || !price?.available) range = na(mc?.reason ?? price?.reason ?? 'No market value');
  else {
    const g1 = growth.value / 100, gT = lr.value / 100;
    // Year t growth fades in a straight line from g1 (year 1) to gT (year Y).
    const at = premium => { const r = (ten.value + premium) / 100; if (r - gT < v.min_spread_points / 100) return undefined;
      let cash = oe.value, pv = 0;
      for (let t = 1; t <= Y; t++) { cash *= 1 + g1 + (gT - g1) * (t - 1) / (Y - 1); pv += cash / (1 + r) ** t; }
      const final = cash * (1 + gT) / (r - gT) / (1 + r) ** Y, equity = pv + final;
      return {premium, discount_rate: r2(r * 100), equity_value: Math.round(equity), first_10_years: Math.round(pv), after_10_years: Math.round(final), per_share: r2(price.close * equity / mc.value)}; };
    const lo = at(v.premium_percent.low_value), mid = at(v.premium_percent.middle), hi = at(v.premium_percent.high_value);
    range = !lo || !mid || !hi ? na(`Discount rate is within ${v.min_spread_points} point of the long-run growth rate, so the model breaks down`)
      : {available: true, unit: 'USD/shares', low: lo, middle: mid, high: hi, margin_of_safety_price: r2(mid.per_share * (1 - v.margin_of_safety_percent / 100)), price: price.close, price_date: price.date,
        calculation: {formula: `${v.model}; r = 10-year Treasury + ${v.premium_percent.high_value} to ${v.premium_percent.low_value} points; growth ${growth.value}% fading to ${lr.value}% over ${Y} years; per share = price x equity value / market cap`, method: cfg.version},
        inputs: [{name: 'owner earnings (TTM)', value: oe.value}, tenFact, {name: 'company growth, year 1', value: growth.value}, {name: lr.name, value: lr.value, source: lr.source}, {name: 'market cap', value: mc.value}, {name: 'price', value: price.close, period: {end: price.date}}]};
  }

  let priceWord, verdict;
  if (!range.available) verdict = {word: oe.available && !(oe.value > 0) ? 'cannot be valued' : 'not enough history', reason: range.reason};
  else {
    priceWord = price.close <= range.margin_of_safety_price ? 'at a discount' : price.close <= range.high.per_share ? 'fair' : 'expensive';
    const q = dur.state === 'durable' ? true : dur.state === 'not durable' ? false : null;
    verdict = {word: q === true ? {['at a discount']: 'quality at a discount', fair: 'quality, fairly priced', expensive: 'quality, but expensive'}[priceWord]
      : q === false ? `${priceWord}, not durable` : `${priceWord} (durability not determined)`, price_word: priceWord, durability: dur.summary};
  }
  return {method: cfg.version, durability: dur, owner_earnings: oe, owner_earnings_text: cfg.owner_earnings.text, owner_earnings_yield: oeYield, growth, value_range: range, verdict,
    rules: {verdict: cfg.verdict.text, model: v.model, discount: v.discount, growth: v.growth},
    macro: {ten_year: ten.available ? tenFact : na(ten.reason), long_run: lr,
      nominal_gdp_now: (() => { const n = macroSeries(macro, 'B-G1.ngdp-4q'); return n.available ? {available: true, name: n.name, value: n.value, period: {end: n.reference}} : na(n.reason); })()}};
}
