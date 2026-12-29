// Part 3 stage 2: durability, three checks for a lasting business (config/val5.json). Shown beside the
// return offered (lib/fair-value.mjs) and never part of it. Inputs are figures already built and
// checked elsewhere (statements, Part 1); anything missing makes its check unavailable with the reason.
const na = reason => ({available: false, reason});
const r2 = v => Number(v.toFixed(2));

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
