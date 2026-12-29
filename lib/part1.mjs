// Part 1: financial metrics over the last 20 quarters, with fixed trend calls (P1-1, TR-1;
// docs/ARCHITECTURE.md section 5a). Every value is a fact with its inputs; anything that cannot be
// built is unavailable with the reason, never a guess.
const DAY = 864e5;
const r2 = v => Number(v.toFixed(2)), r4 = v => Number(v.toFixed(4));
const na = (reason, period) => ({available: false, reason, ...(period ? {period} : {})});
const ref = f => f.source ?? (f.calculation ? {derived: f.calculation, value: f.value, period: f.period} : undefined);
const inp = (name, f) => ({name, value: f.value, period: f.period, ...(ref(f) ? {source: ref(f)} : {})});

// The quarter grid: the last N fiscal quarters that any main line reports (filed quarters and
// quarters derived from year-to-date or full-year columns).
export function quarterGrid(L, n) {
  const ends = new Map();
  for (const k of ['revenue', 'net_income', 'operating_income', 'operating_cash_flow'])
    for (const f of L[k]?.series ?? []) if (f.available && f.period.type === 'Q' && !ends.has(f.period.end)) ends.set(f.period.end, {start: f.period.start, end: f.period.end, type: 'Q'});
  return [...ends.values()].sort((a, b) => a.end.localeCompare(b.end)).slice(-n);
}

const qFact = (L, line, q) => L[line]?.series.find(f => f.available && f.period.type === (q.type ?? 'Q') && f.period.end === q.end);
const fyEnds = L => new Set((L.revenue?.series ?? L.net_income.series).filter(f => f.period.type === 'FY').map(f => f.period.end));
function lineAt(L, line, q) {
  const f = qFact(L, line, q);
  if (f) return f;
  if (!L[line]?.series.some(x => x.available)) return na(`${line} is not reported in this company's filings`, q);
  if (q.type === 'FY') return na(`No ${line} for the fiscal year ending ${q.end}`, q);
  const fy = fyEnds(L).has(q.end) && ['eps_diluted', 'diluted_shares'].includes(line) ? '; the 10-K reports only the full year, and a fourth quarter cannot be derived for per-share or average figures' : '';
  return na(`No ${line} for the quarter ending ${q.end}${fy}`, q);
}
const instantAt = (L, line, end) => L[line]?.series.find(f => f.available && f.period.type === 'I' && f.period.end === end);
function debtAt(L, end) {
  const parts = ['debt_current', 'commercial_paper', 'debt_noncurrent'].map(k => [k, instantAt(L, k, end)]).filter(([, f]) => f);
  if (parts.length) return {available: true, value: parts.reduce((a, [, f]) => a + f.value, 0), unit: 'USD', period: {end, type: 'I'},
    calculation: {formula: parts.map(([k]) => k).join(' + '), method: 'P1-1'}, inputs: parts.map(([k, f]) => inp(k, f))};
  const t = instantAt(L, 'debt_total', end);
  return t ? {...t, calculation: {formula: 'debt_total', method: 'P1-1'}} : na(`No debt lines filed at ${end}`, {end, type: 'I'});
}

// P1-4: operating lease liabilities at a balance-sheet date, for invested capital. The filed total
// when there is one, else current + noncurrent when both are filed. A company that has never filed
// an operating lease liability counts as having none (0); one that files them, but not at this
// date, is unavailable rather than guessed.
const LEASE = ['lease_total', 'lease_current', 'lease_noncurrent'];
function leaseAt(L, end) {
  const t = instantAt(L, 'lease_total', end);
  if (t) return {...t, calculation: {formula: 'lease_total', method: 'P1-4'}};
  const c = instantAt(L, 'lease_current', end), n = instantAt(L, 'lease_noncurrent', end);
  if (c && n) return {available: true, value: c.value + n.value, unit: 'USD', period: {end, type: 'I'},
    calculation: {formula: 'lease_current + lease_noncurrent', method: 'P1-4'}, inputs: [inp('lease_current', c), inp('lease_noncurrent', n)]};
  if (!LEASE.some(k => L[k]?.series.some(f => f.available)))
    return {available: true, value: 0, unit: 'USD', period: {end, type: 'I'}, calculation: {formula: 'no operating lease liability is filed in any period, so 0', method: 'P1-4'}};
  return na(`No operating lease liability filed at ${end}`, {end, type: 'I'});
}

function ratioFact(num, den, {percent, names, period}) {
  if (!num.available) return na(num.reason, period);
  if (!den.available) return na(den.reason, period);
  if (!(den.value > 0)) return na(`${names[1]} is not positive (${den.value})`, period);
  const v = num.value / den.value * (percent ? 100 : 1);
  return {available: true, value: percent ? r2(v) : r4(v), unit: percent ? 'percent' : 'ratio', period,
    calculation: {formula: `${names[0]} / ${names[1]}`, method: 'P1-1'}, inputs: [inp(names[0], num), inp(names[1], den)]};
}

// One metric's value for one period: a quarter, or a fiscal year (P1-2).
function quarterValue(L, b, q) {
  if (b.line) return lineAt(L, b.line, q);
  if (b.ratio) return ratioFact(lineAt(L, b.ratio[0], q), lineAt(L, b.ratio[1], q), {percent: b.percent, names: b.ratio, period: q});
  if (b.diff) {
    const [a, c] = b.diff.map(k => lineAt(L, k, q));
    if (!a.available) return na(a.reason, q);
    if (!c.available) return na(c.reason, q);
    return {available: true, value: a.value - c.value, unit: 'USD', period: q, calculation: {formula: `${b.diff[0]} - ${b.diff[1]}`, method: 'P1-1'}, inputs: [inp(b.diff[0], a), inp(b.diff[1], c)]};
  }
  if (b.instant) return instantAt(L, b.instant[0], q.end) ?? na(`No ${b.instant[0]} filed at ${q.end}`, {end: q.end, type: 'I'});
  if (b.debt) return debtAt(L, q.end);
  if (b.debt_ratio) {
    const eq = instantAt(L, b.debt_ratio, q.end) ?? na(`No ${b.debt_ratio} filed at ${q.end}`);
    return ratioFact(debtAt(L, q.end), eq, {names: ['debt', b.debt_ratio], period: {end: q.end, type: 'I'}});
  }
  throw new Error(`Unknown Part 1 build ${JSON.stringify(b)}`);
}

const contiguous = qs => qs.every((q, i) => i === 0 || Math.abs((Date.parse(q.start) - Date.parse(qs[i - 1].end)) / DAY - 1) <= 3);

// Trailing four quarters ending at grid index i (sums, or a ratio of sums).
function ttmAt(L, m, grid, series, i) {
  if (i < 3) return na('Fewer than four quarters in the window');
  const qs = grid.slice(i - 3, i + 1), period = {start: qs[0].start, end: qs[3].end, type: 'TTM'};
  if (!contiguous(qs)) return na('The last four quarters are not contiguous', period);
  const b = m.build;
  if (b.ratio) {
    const sum = k => { const fs = qs.map(q => lineAt(L, k, q)); const bad = fs.find(f => !f.available);
      return bad ? na(bad.reason) : {available: true, value: fs.reduce((a, f) => a + f.value, 0), period, calculation: {formula: `sum of 4 quarters of ${k}`, method: 'P1-1'}, inputs: fs.map(f => inp(k, f))}; };
    return ratioFact(sum(b.ratio[0]), sum(b.ratio[1]), {percent: b.percent, names: b.ratio.map(k => `${k}_ttm`), period});
  }
  const fs = series.slice(i - 3, i + 1), bad = fs.find(f => !f.available);
  if (bad) return na(bad.reason, period);
  return {available: true, value: fs.reduce((a, f) => a + f.value, 0), unit: fs[0].unit, period, calculation: {formula: 'sum of the last 4 quarters', method: 'P1-1'}, inputs: fs.map(f => inp(m.id, f))};
}

// Change against a year earlier: percentage points for percentages, else relative change.
export function changeFact(now, before, label) {
  if (!now.available) return na(now.reason);
  if (!before?.available) return na(before?.reason ?? 'No value a year earlier');
  if (now.unit === 'percent') return {available: true, value: r2(now.value - before.value), unit: 'percentage points', period: {start: before.period.end, end: now.period.end},
    calculation: {formula: `${label} now - ${label} a year earlier`, method: 'P1-1'}, inputs: [inp('now', now), inp('a year earlier', before)]};
  // P1-3: from a loss (or zero) a percentage means nothing, so the change is shown in the metric's own unit.
  if (!(before.value > 0)) return {available: true, value: r4(now.value - before.value), unit: now.unit, absolute: true, period: {start: before.period.end, end: now.period.end},
    calculation: {formula: `${label} now - ${label} a year earlier (a year earlier was not positive, so the change is in ${now.unit}, not percent)`, method: 'P1-3'}, inputs: [inp('now', now), inp('a year earlier', before)]};
  return {available: true, value: r2((now.value / before.value - 1) * 100), unit: 'percent', period: {start: before.period.end, end: now.period.end},
    calculation: {formula: `${label} now / ${label} a year earlier - 1`, method: 'P1-1'}, inputs: [inp('now', now), inp('a year earlier', before)]};
}

// TR-2: the fixed trend call. Returns a fact whose value is the 1-year change behind the call.
export function trendCall(series, rule, {unit, better} = {}) {
  const pts = series.map((f, i) => [i, f]).filter(([, f]) => f.available);
  const n8 = series.length;
  // Each of the latest 4 quarters is paired with the same quarter a year earlier; a quarter missing
  // in either year (such as a fourth quarter that 10-Ks do not report per share) drops the pair.
  const pairs = [0, 1, 2, 3].map(k => [series[n8 - 8 + k], series[n8 - 4 + k]]).filter(([a, b]) => a?.available && b?.available);
  if (pts.length < rule.min_points || pairs.length < rule.min_pairs) return na(`Not enough history: ${rule.version} needs at least ${rule.min_pairs} of the latest 4 quarters with the same quarter a year earlier, and ${rule.min_points} quarters in the window`);
  const mean = fs => fs.reduce((a, f) => a + f.value, 0) / fs.length;
  const recentF = pairs.map(p => p[1]), priorF = pairs.map(p => p[0]);
  const recent = mean(recentF), prior = mean(priorF);
  const pctUnit = unit === 'percent';
  let change, threshold;
  if (pctUnit) { change = recent - prior; threshold = rule.threshold_points; }
  // TR-2: measured against the size of the earlier average, so a shrinking loss counts as rising.
  else { if (prior === 0) return na('Not meaningful: the earlier average is zero'); change = (recent - prior) / Math.abs(prior) * 100; threshold = rule.threshold_relative_percent; }
  // Least-squares slope over the window, per quarter.
  const n = pts.length, mx = pts.reduce((a, [x]) => a + x, 0) / n, my = pts.reduce((a, [, f]) => a + f.value, 0) / n;
  const slope = pts.reduce((a, [x, f]) => a + (x - mx) * (f.value - my), 0) / pts.reduce((a, [x]) => a + (x - mx) ** 2, 0);
  const big = Math.abs(change) > threshold, agrees = Math.sign(slope) === Math.sign(change);
  const move = big && agrees ? (change > 0 ? 'up' : 'down') : 'flat';
  const u = pctUnit ? ' pts' : '%';
  const why = !big ? `1-year change ${r2(change)}${u} is within ±${threshold}${u}`
    : !agrees ? `1-year change ${r2(change)}${u} disagrees with the ${n}-quarter slope` : `1-year change ${r2(change)}${u}, and the ${n}-quarter slope agrees`;
  const span = fs => ({start: fs[0].period.start ?? fs[0].period.end, end: fs.at(-1).period.end});
  return {available: true, label: {up: 'Rising', down: 'Falling', flat: 'Flat'}[move], move, tone: move === 'flat' || !better ? 'neutral' : move === better ? 'good' : 'bad',
    value: r2(change), unit: pctUnit ? 'percentage points' : 'percent', explain: why + (pairs.length < 4 ? ` (${pairs.length} matched quarters)` : ''),
    calculation: {formula: rule.text, method: rule.version},
    inputs: [{name: `average of the latest ${pairs.length} quarters`, value: r4(recent), period: span(recentF)},
      {name: 'average of the same quarters a year earlier', value: r4(prior), period: span(priorF)},
      {name: `least-squares slope per quarter over ${n} quarters`, value: r4(slope)}]};
}

// Compound annual growth between the latest fiscal year and the one N years before it.
export function cagr(L, line, years) {
  const fy = L[line].series.filter(f => f.available && f.period.type === 'FY');
  const last = fy.at(-1);
  if (!last) return na('No fiscal years filed');
  const target = Date.parse(last.period.end) - years * 365.25 * DAY;
  const first = fy.find(f => Math.abs(Date.parse(f.period.end) - target) <= 20 * DAY);
  if (!first) return na(`No fiscal year about ${years} years before ${last.period.end}`);
  if (!(first.value > 0) || !(last.value > 0)) return na(`No growth rate: the ${first.value > 0 ? 'latest' : 'starting'} year was a loss or zero (FY ${first.value > 0 ? last.period.end : first.period.end})`);
  return {available: true, value: r2(((last.value / first.value) ** (1 / years) - 1) * 100), unit: 'percent a year', period: {start: first.period.end, end: last.period.end},
    calculation: {formula: `(${line} FY ${last.period.end} / ${line} FY ${first.period.end})^(1/${years}) - 1`, method: 'P1-1'}, inputs: [inp(`${line} latest FY`, last), inp(`${line} FY ${years} years earlier`, first)]};
}
function change5(L, line, years) {
  const fy = L[line].series.filter(f => f.available && f.period.type === 'FY'), last = fy.at(-1);
  if (!last) return na('No fiscal years filed');
  const target = Date.parse(last.period.end) - years * 365.25 * DAY;
  const first = fy.find(f => Math.abs(Date.parse(f.period.end) - target) <= 20 * DAY);
  if (!first) return na(`No fiscal year about ${years} years before ${last.period.end}`);
  return {available: true, value: r2((last.value / first.value - 1) * 100), unit: 'percent', period: {start: first.period.end, end: last.period.end},
    calculation: {formula: `${line} FY ${last.period.end} / ${line} FY ${first.period.end} - 1`, method: 'P1-1'}, inputs: [inp('latest FY average', last), inp(`FY average ${years} years earlier`, first)]};
}

// P1-5: pretax income for a fiscal year. When the total is not filed (Oracle tags only its domestic
// and foreign parts), net income + income tax, both filed for that year.
function pretaxFY(L, fyOf, end) {
  const p = fyOf('pretax_income');
  if (p) return p;
  const ni = fyOf('net_income'), tax = fyOf('income_tax');
  if (!ni || !tax) return undefined;
  return {available: true, value: ni.value + tax.value, unit: 'USD', period: ni.period, calculation: {formula: 'net_income + income_tax (pretax income not filed)', method: 'P1-5'}, inputs: [inp('net_income', ni), inp('income_tax', tax)]};
}
// P1-5: operating income for a fiscal year when the company does not file it (retailers such as TJX
// and homebuilders present no operating income line): pretax income with interest taken back out.
// Net interest when filed (pretax - net interest income); else pretax + interest expense; else, when
// no interest line is filed for the year (homebuilders capitalize interest into cost of sales),
// pretax income itself, which can only understate operating income.
function ebitFY(L, fyOf, pre, end) {
  const net = fyOf('interest_net'), ie = fyOf('interest_expense');
  const base = {available: true, unit: 'USD', period: pre.period};
  if (net) return {...base, value: pre.value - net.value, calculation: {formula: 'pretax_income - interest_net (operating income not filed)', method: 'P1-5'}, inputs: [inp('pretax_income', pre), inp('interest_net', net)]};
  if (ie) return {...base, value: pre.value + ie.value, calculation: {formula: 'pretax_income + interest_expense (operating income not filed)', method: 'P1-5'}, inputs: [inp('pretax_income', pre), inp('interest_expense', ie)]};
  return {...base, value: pre.value, calculation: {formula: `pretax_income (operating income and interest not filed for FY ${end}; understates operating income by any interest)`, method: 'P1-5'}, inputs: [inp('pretax_income', pre)]};
}

// Annual returns on capital for each of the last N fiscal years.
function annualReturns(L, kind, years) {
  const fys = L.net_income.series.filter(f => f.available && f.period.type === 'FY').slice(-years);
  return fys.map(ni => {
    const end = ni.period.end, prevEnd = new Date(Date.parse(ni.period.start) - DAY).toISOString().slice(0, 10), period = {start: ni.period.start, end, type: 'FY'};
    const at = (k, e) => instantAt(L, k, e);
    const pair = (fn, name) => { const a = fn(prevEnd), b = fn(end);
      if (!a?.available || !b?.available) return na(`No ${name} at both ${prevEnd} and ${end}`);
      return {available: true, value: (a.value + b.value) / 2, period: {start: prevEnd, end}, calculation: {formula: `average of ${name} at the start and end of the year`, method: 'P1-1'}, inputs: [inp(`${name} ${prevEnd}`, a), inp(`${name} ${end}`, b)]}; };
    if (kind === 'roe') return ratioFact(ni, pair(e => at('equity', e), 'equity'), {percent: true, names: ['net_income', 'average_equity'], period});
    const fyOf = k => L[k]?.series.find(f => f.available && f.period.type === 'FY' && f.period.end === end);
    const tax = fyOf('income_tax'), pre = pretaxFY(L, fyOf, end), oi = fyOf('operating_income') ?? (pre && ebitFY(L, fyOf, pre, end));
    if (!oi) return na(`No operating income for FY ${end}, and no pretax income to rebuild it from`, period);
    if (!tax || !pre) return na(`No income tax and pretax income for FY ${end}, so no tax rate`, period);
    // P1-3: a loss year pays no tax on operating results, so NOPAT is operating income itself.
    const loss = !(pre.value > 0), rate = loss ? 0 : tax.value / pre.value;
    if (!(rate >= 0 && rate <= 0.5)) return na(`Effective tax rate ${r2(rate * 100)}% for FY ${end} is outside 0 to 50%, so NOPAT is not meaningful`, period);
    const nopat = {available: true, value: oi.value * (1 - rate), period, calculation: loss ? {formula: 'operating_income (pretax income was not positive, so the tax rate is taken as 0)', method: 'P1-3'} : {formula: 'operating_income x (1 - income_tax / pretax_income)', method: 'P1-1'}, inputs: [inp('operating_income', oi), inp('income_tax', tax), inp('pretax_income', pre)]};
    const ic = e => { const d = debtAt(L, e), l = leaseAt(L, e), q = at('equity', e), c = at('cash', e);
      if (!d.available || !l.available || !q || !c) return na('missing');
      return {available: true, value: d.value + l.value + q.value - c.value, period: {end: e, type: 'I'}, calculation: {formula: 'debt + operating lease liabilities + equity - cash', method: 'P1-4'}, inputs: [inp('debt', d), inp('operating lease liabilities', l), inp('equity', q), inp('cash', c)]}; };
    return ratioFact(nopat, pair(ic, 'invested capital (debt + operating leases + equity - cash)'), {percent: true, names: ['nopat', 'average_invested_capital'], period});
  });
}

function summarize(annual, years) {
  const ok = annual.filter(f => f.available);
  if (ok.length < years) return na(`${ok.length} of ${years} fiscal years can be computed`);
  const vals = ok.map(f => f.value);
  return {available: true, value: r2(vals.reduce((a, v) => a + v, 0) / vals.length), unit: 'percent', min: Math.min(...vals), max: Math.max(...vals),
    period: {start: ok[0].period.start, end: ok.at(-1).period.end}, calculation: {formula: `average of ${years} fiscal years; range is the lowest to highest year`, method: 'P1-1'},
    inputs: ok.map(f => ({name: `FY ${f.period.end}`, value: f.value, period: f.period}))};
}

// Every filed fiscal year (older years are kept for review), oldest first.
export function fiscalYears(L) {
  const ends = new Map();
  for (const k of ['revenue', 'net_income', 'operating_income', 'operating_cash_flow'])
    for (const f of L[k]?.series ?? []) if (f.available && f.period.type === 'FY' && !ends.has(f.period.end)) ends.set(f.period.end, {start: f.period.start, end: f.period.end, type: 'FY'});
  return [...ends.values()].sort((a, b) => a.end.localeCompare(b.end));
}

// statements: buildStatements result. config: config/part1.json.
export function buildPart1(statements, config) {
  const L = statements.lines, rule = config.trend_rule;
  const grid = quarterGrid(L, config.quarters), years = fiscalYears(L);
  const metrics = config.metrics.map(m => {
    const head = {id: m.id, name: m.name, group: m.group, tier: m.tier, show: m.show ?? 'annual', ...(m.better ? {better: m.better} : {})};
    if (m.annual) {
      const annual = annualReturns(L, m.annual, config.annual_years);
      const latest = annual.at(-1) ?? na('No fiscal years filed');
      return {...head, annual, latest, average: summarize(annual, config.annual_years), change: changeFact(latest, annual.at(-2), m.name),
        trend: na('Returns are judged on their 5-year average and range, not a quarterly trend')};
    }
    const series = grid.map(q => quarterValue(L, m.build, q));
    const unit = series.find(f => f.available)?.unit;
    const last = grid.length - 1;
    // Quarter metrics show the newest quarter that has a value, if it is one of the last two (a
    // fourth quarter can be missing for per-share and average figures), against the same quarter a year earlier.
    const li = m.show === 'ttm' ? last : [last, last - 1].find(i => series[i]?.available) ?? last;
    const latest = m.show === 'ttm' ? ttmAt(L, m, grid, series, last) : (series[li] ?? na('No quarters filed'));
    const yearAgo = m.show === 'ttm' ? ttmAt(L, m, grid, series, last - 4) : series[li - 4];
    return {...head, unit, series, fiscal_years: years.map(y => quarterValue(L, m.build, y)), latest, change: changeFact(latest, yearAgo, m.name), trend: trendCall(series, rule, {unit, better: m.better}),
      ...(m.cagr ? {cagr5: cagr(L, m.cagr, config.annual_years)} : {}),
      ...(m.change5 ? {change5: change5(L, m.change5, config.annual_years)} : {})};
  });
  return {method: config.version, trend_rule: rule, quarters: grid, groups: config.groups, metrics};
}
