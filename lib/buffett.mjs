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
  // Shown whether the check passes, fails or cannot decide: the plain average of the filed years.
  const average = years.length ? {average_percent: r2(years.reduce((a, f) => a + f.value, 0) / years.length), average_years: years.length,
    average_from: years[0].period.end, average_to: years.at(-1).period.end} : {};
  const roic = !settled ? {...na(`Return on invested capital is available for ${years.length} of the last ${y} fiscal years, too few to decide`), ...average}
    : {available: true, ...average, pass: above >= d.roic_years_needed, ...(above >= d.roic_years_needed ? {} : {failure: 'Low returns on capital'}), value: above, unit: `of ${y} years above ${d.roic_min_percent}%${years.length < y ? ` (${y - years.length} not available)` : ''}`,
      rule: `Return on invested capital above ${d.roic_min_percent}% in at least ${d.roic_years_needed} of the last ${y} fiscal years`,
      inputs: years.map(f => ({name: `ROIC FY ${f.period.end}`, value: f.value}))};
  const gm = fyRatio(L, 'gross_profit', 'revenue', y);
  const gmOk = gm.filter(g => !g.missing);
  const margins = gmOk.length < y ? na(gm.length < y ? `Only ${gm.length} fiscal years of revenue` : 'Gross profit is not filed for every one of the last 5 fiscal years (banks and insurers do not report it)')
    : (() => {
      // VAL-4.3: wobble around the straight-line trend (standard deviation of the residuals of a
      // least-squares line through the yearly margins, n - 2 degrees of freedom). A steady climb or
      // fall is not wobble; an erratic margin is, whichever way it heads.
      const ys = gmOk.map(g => g.value), n = ys.length, mx = (n - 1) / 2, my = ys.reduce((a, v) => a + v, 0) / n;
      const slope = ys.reduce((a, v, i) => a + (i - mx) * (v - my), 0) / ys.reduce((a, _, i) => a + (i - mx) ** 2, 0);
      const wobble = r2(Math.sqrt(ys.reduce((a, v, i) => a + (v - (my + slope * (i - mx))) ** 2, 0) / (n - 2)));
      const range = r2(Math.max(...ys) - Math.min(...ys));
      const erratic = wobble > d.gross_margin_max_wobble_points, shrinking = r2(slope) < -d.gross_margin_max_decline_points_per_year;
      return {available: true, pass: !erratic && !shrinking, value: wobble, unit: 'percentage points of wobble around the trend',
        ...(erratic || shrinking ? {failure: [erratic && 'Erratic margins', shrinking && 'Shrinking margins'].filter(Boolean).join(', ')} : {}),
        trend_points_per_year: r2(slope), range_points: range,
        rule: `Gross margin wobbles no more than ${d.gross_margin_max_wobble_points} percentage points around its trend line, and the trend falls no faster than ${d.gross_margin_max_decline_points_per_year} points a year, over the last ${y} fiscal years`,
        calculation: {formula: 'standard deviation of the yearly gross margins around their least-squares line (n - 2)', method: cfg.version},
        inputs: gmOk.map(g => ({name: `gross margin FY ${g.end}`, value: g.value, unit: 'percent'}))}; })();
  const debtM = part1?.metrics?.find(m => m.id === 'debt')?.latest, fcfM = part1?.metrics?.find(m => m.id === 'free_cash_flow')?.latest;
  const debt = !debtM?.available ? na(`Debt: ${debtM?.reason ?? 'not available'}`) : !fcfM?.available ? na(`Free cash flow: ${fcfM?.reason ?? 'not available'}`)
    : (() => { const yrs = debtM.value === 0 ? 0 : fcfM.value > 0 ? r2(debtM.value / fcfM.value) : Infinity;
      return {available: true, pass: yrs <= d.debt_max_years_of_fcf, ...(yrs <= d.debt_max_years_of_fcf ? {} : {failure: 'Too much debt'}), ...(Number.isFinite(yrs) ? {value: yrs} : {}), unit: 'years of free cash flow to repay debt',
        ...(Number.isFinite(yrs) ? {} : {note: 'Free cash flow is not positive while there is debt'}),
        rule: `Debt repayable from at most ${d.debt_max_years_of_fcf} years of free cash flow (trailing twelve months)`,
        inputs: [{name: 'debt (latest quarter)', value: debtM.value, period: debtM.period}, {name: 'free cash flow (TTM)', value: fcfM.value, period: fcfM.period}]}; })();
  const checks = {roic, margins, debt};
  const all = Object.values(checks);
  const durable = all.every(c => c.available) ? all.every(c => c.pass) : all.some(c => c.available && !c.pass) ? false : null;
  const state = durable === true ? 'durable' : durable === false ? 'not durable' : 'durability not determined';
  return {checks, state, summary: state};
}

// Revenue for the twelve months ending about a year before the trailing-twelve-month revenue: the
// four quarters ending within 10 days of that date, or the fiscal year ending then.
function priorYearRevenue(L) {
  const cur = L.revenue?.ttm;
  if (!cur?.available) return na(`No trailing revenue: ${cur?.reason ?? 'not filed'}`);
  const target = Date.parse(cur.period.end) - 365 * DAY, near = e => Math.abs(Date.parse(e) - target) <= 10 * DAY;
  const s = (L.revenue.series ?? []).filter(f => f.available);
  const q = s.filter(f => f.period.type === 'Q'), i = q.findIndex(f => near(f.period.end));
  if (i >= 3) {
    const four = q.slice(i - 3, i + 1);
    if (four.every((f, k) => k === 0 || Math.abs((Date.parse(f.period.start) - Date.parse(four[k - 1].period.end)) / DAY - 1) <= 1))
      return {available: true, value: four.reduce((a, f) => a + f.value, 0), period: {start: four[0].period.start, end: four[3].period.end, type: 'TTM'}};
  }
  const fy = s.find(f => f.period.type === 'FY' && near(f.period.end));
  return fy ? {available: true, value: fy.value, period: {...fy.period, type: 'TTM'}} : na(`No revenue filed for the twelve months ending near ${new Date(target).toISOString().slice(0, 10)}`);
}

// Net property, plant and equipment over revenue, averaged over the fiscal years (of the last `years`)
// where both are filed for the same year end.
function ppeToSales(L, years) {
  const fy = (L.revenue?.series ?? []).filter(f => f.available && f.period.type === 'FY' && f.value > 0).slice(-years);
  const ppe = (L.ppe_net?.series ?? []).filter(f => f.available);
  const rows = fy.map(r => { const p = ppe.find(f => Math.abs(Date.parse(f.period.end) - Date.parse(r.period.end)) <= 3 * DAY);
    return p ? {end: r.period.end, ppe: p.value, revenue: r.value, ratio: p.value / r.value} : null; }).filter(Boolean);
  return rows;
}

// Owner earnings (VAL-4.2, Greenwald): net income + D&A - maintenance capex, trailing twelve months.
// Maintenance capex = all capex - growth capex; growth capex = average PP&E/sales x the rise in sales
// over the year. Falling or flat sales: no growth capex. Growth capex above all capex: all capex is
// growth, maintenance is zero. PP&E/sales not available: all capex counted as maintenance (the
// conservative VAL-4 reading), with the reason.
export function ownerEarnings(L, cfg) {
  const oc = cfg?.owner_earnings ?? {}, method = cfg?.version ?? 'VAL-4.2', minYears = oc.ppe_years_needed ?? 3;
  const ni = L.net_income.ttm, da = L.depreciation?.ttm, cx = L.capex?.ttm;
  for (const [n, f] of [['net income', ni], ['depreciation and amortization', da], ['capital spending', cx]]) if (!f?.available) return na(`No trailing ${n}: ${f?.reason ?? 'not filed'}`);
  const rows = ppeToSales(L, cfg?.years ?? 5), prior = priorYearRevenue(L), cur = L.revenue?.ttm;
  const base = [{name: 'net income (TTM)', value: ni.value, period: ni.period}, {name: 'depreciation and amortization (TTM)', value: da.value, period: da.period}, {name: 'capital spending (TTM)', value: cx.value, period: cx.period}];
  let split;
  if (rows.length < minYears) split = {available: false, reason: `Net property, plant and equipment is filed for ${rows.length} of the last ${cfg?.years ?? 5} fiscal year ends (${minYears} needed), so growth spending cannot be separated`};
  else if (!prior.available) split = {available: false, reason: prior.reason};
  else {
    const ratio = rows.reduce((a, r) => a + r.ratio, 0) / rows.length, rise = cur.value - prior.value;
    const raw = rise > 0 ? ratio * rise : 0, growth = Math.min(raw, cx.value);
    split = {available: true, ratio: Number(ratio.toFixed(4)), sales_rise: rise, growth_capex: growth, maintenance_capex: cx.value - growth,
      case: rise <= 0 ? 'sales did not rise, so all capital spending counts as upkeep' : raw > cx.value ? 'the growth estimate is more than all capital spending, so all of it counts as growth and upkeep is zero' : 'normal',
      inputs: [...rows.map(r => ({name: `net PP&E / revenue FY ${r.end}`, value: Number((r.ratio * 100).toFixed(2)), unit: 'percent', inputs: [{name: 'net PP&E', value: r.ppe}, {name: 'revenue', value: r.revenue}]})),
        {name: 'revenue (TTM)', value: cur.value, period: cur.period}, {name: 'revenue (prior twelve months)', value: prior.value, period: prior.period}]};
  }
  const maint = split.available ? split.maintenance_capex : cx.value;
  return {available: true, value: ni.value + da.value - maint, unit: 'USD',
    calculation: {formula: split.available ? 'net_income_ttm + depreciation_ttm - (capex_ttm - growth_capex); growth_capex = min(capex_ttm, max(0, avg(net PP&E / revenue) x (revenue_ttm - revenue_prior_12m)))' : 'net_income_ttm + depreciation_ttm - capex_ttm (growth spending could not be separated)', method},
    capex_split: split.available ? split : {available: false, reason: split.reason},
    all_capex_value: ni.value + da.value - cx.value,
    inputs: [...base, ...(split.available ? [{name: 'growth capital spending (estimated)', value: split.growth_capex}, {name: 'maintenance capital spending', value: split.maintenance_capex}] : [])]};
}

// statements, part1, valuation (VAL-1), price (latest), macro snapshot, config.
export function buffettChecks({statements, part1, valuation, price, macro, longRun}, cfg) {
  const L = statements.lines, v = cfg.value, Y = cfg.long_run?.stage_years ?? 10;
  const dur = durability(L, part1, cfg);
  const oe = ownerEarnings(L, cfg);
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
