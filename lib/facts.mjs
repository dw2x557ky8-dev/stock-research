// Statement facts from SEC company facts (docs/ARCHITECTURE.md section 4).
// Point in time: only facts filed before the cutoff count. When a period was reported more than
// once (restatements, the prior-year column of a later filing), the latest filing before the
// cutoff wins and the earlier values are kept as `superseded`.
const DAY = 864e5;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;

// 'FY' for about a year, 'Q' for about a quarter, 'H' and '9M' for year-to-date columns (10-Q cash
// flow statements report only those; quarters are derived from them), else null.
export function periodType(start, end) {
  if (!start) return null;
  const d = days(start, end);
  if (d >= 350 && d <= 380) return 'FY';
  if (d >= 80 && d <= 115) return 'Q';   // 16-week retail quarters are 112 days
  if (d >= 165 && d <= 200) return 'H';
  if (d >= 245 && d <= 290) return '9M';
  return null;
}
export const MAX_AGE_DAYS = 200;   // a "latest" or TTM value must end within this many days of the cutoff
const stale = (end, cutoff) => cutoff && Date.parse(end) < Date.parse(cutoff) - MAX_AGE_DAYS * DAY;

// Only periodic reports count. Other filings repeat figures (a proxy statement, DEF 14A, repeats
// net income for pay-versus-performance tables) and would otherwise win as the latest filing.
export const PERIODIC_FORMS = /^(10-K|10-KT|10-Q|20-F|40-F)(\/A)?$/;

// All values of one concept ("us-gaap:Revenues") in one unit, from periodic reports filed before the cutoff.
export function conceptValues(companyFacts, concept, unit, cutoff) {
  const [ns, name] = concept.split(':');
  const rows = companyFacts?.facts?.[ns]?.[name]?.units?.[unit] ?? [];
  return rows.filter(r => typeof r.val === 'number' && Number.isFinite(r.val) && PERIODIC_FORMS.test(r.form ?? '') && (!cutoff || r.filed < cutoff.slice(0, 10)));
}

export function sourceOf(cik, concept, r, artifact) {
  return {publisher: 'SEC', kind: 'xbrl', concept, form: r.form, accession: r.accn, filed: r.filed, fy: r.fy, fp: r.fp,
    url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${r.accn.replaceAll('-', '')}/`,
    ...(artifact ? {artifact_sha256: artifact.sha256, retrieved_at: artifact.retrieved_at} : {})};
}

// One series per concept-map line: [{period:{start?,end,type}, value, unit, source, superseded?}], oldest first.
export function lineSeries(companyFacts, line, spec, {cutoff, artifact} = {}) {
  const cik = String(companyFacts.cik).padStart(10, '0');
  const byPeriod = new Map();
  for (const concept of spec.concepts) {
    const rows = conceptValues(companyFacts, concept, spec.unit, cutoff);
    // Group this concept's rows by period, latest filing first.
    const groups = new Map();
    for (const r of rows) {
      const type = spec.kind === 'instant' ? 'I' : periodType(r.start, r.end);
      if (!type || (spec.kind === 'instant' && r.start)) continue;
      // A year-long column in a quarterly report is a trailing twelve months (Amazon tags one for its
      // free cash flow table), not a fiscal year: fiscal years come only from annual reports.
      if (type === 'FY' && /^10-Q/.test(r.form)) continue;
      const key = `${type}|${r.start ?? ''}|${r.end}`;
      (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
    }
    for (const [key, list] of groups) {
      if (byPeriod.has(key)) continue;                // an earlier concept in concept-map order already covers it
      list.sort((a, b) => b.filed.localeCompare(a.filed) || b.accn.localeCompare(a.accn));
      const latest = list.filter(r => r.accn === list[0].accn);
      const [type, start, end] = key.split('|');
      // Several values in one filing for one period: share classes (summed where allowed) or a conflict.
      let value = latest[0].val, note;
      const distinct = [...new Set(latest.map(r => r.val))];
      if (distinct.length > 1) {
        if (spec.sum_classes) { value = distinct.reduce((a, b) => a + b, 0); note = `Sum of ${distinct.length} share classes`; }
        else { byPeriod.set(key, {period: {...(start ? {start} : {}), end, type}, available: false, reason: `Filing ${latest[0].accn} reports ${distinct.length} different values for ${concept}`}); continue; }
      }
      const superseded = list.filter(r => r.accn !== latest[0].accn && r.val !== value).map(r => ({value: r.val, accession: r.accn, filed: r.filed}));
      // first_filed: when this period's figure was first public (a later filing's prior-year column
      // repeats it), so point-in-time measures know when it could have been used.
      const firstFiled = list.map(r => r.filed).sort()[0];
      byPeriod.set(key, {period: {...(start ? {start} : {}), end, type}, available: true, value, unit: spec.unit,
        source: {...sourceOf(cik, concept, latest[0], artifact), ...(firstFiled !== latest[0].filed ? {first_filed: firstFiled} : {})}, ...(note ? {note} : {}), ...(superseded.length ? {superseded} : {})});
    }
  }
  return [...byPeriod.values()].sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type));
}

// Missing quarters derived from cumulative columns that share a start date: Q2 = H - Q1,
// Q3 = 9M - H, Q4 = FY - 9M (cash flow statements in 10-Qs are year-to-date only, and there is no
// Q4 10-Q). Then, where no 9M column exists, Q4 = FY - (Q1 + Q2 + Q3). Each derived quarter carries
// its calculation and inputs.
export function withDerivedQ4(series) {
  const out = [...series];
  const hasQ = end => out.some(f => f.available && f.period.type === 'Q' && f.period.end === end);
  const byStart = new Map();
  for (const f of series) if (f.available && ['Q', 'H', '9M', 'FY'].includes(f.period.type)) (byStart.get(f.period.start) ?? byStart.set(f.period.start, []).get(f.period.start)).push(f);
  for (const list of byStart.values()) {
    list.sort((a, b) => a.period.end.localeCompare(b.period.end));
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1], list[i]];
      const start = new Date(Date.parse(a.period.end) + DAY).toISOString().slice(0, 10);
      if (periodType(start, b.period.end) !== 'Q' || hasQ(b.period.end)) continue;
      out.push({period: {start, end: b.period.end, type: 'Q'}, available: true, value: b.value - a.value, unit: b.unit,
        calculation: {formula: `${b.period.type} to ${b.period.end} - ${a.period.type} to ${a.period.end}`, method: 'FM-4'}, inputs: [b.source ?? {derived: b.calculation}, a.source ?? {derived: a.calculation}]});
    }
  }
  const q = out.filter(f => f.available && f.period.type === 'Q');
  for (const fy of series.filter(f => f.available && f.period.type === 'FY')) {
    const inYear = q.filter(f => f.period.start >= fy.period.start && f.period.end <= fy.period.end);
    if (inYear.length !== 3 || hasQ(fy.period.end)) continue;
    const last = inYear.map(f => f.period.end).sort().at(-1);
    const start = new Date(Date.parse(last) + DAY).toISOString().slice(0, 10);
    if (periodType(start, fy.period.end) !== 'Q') continue;
    out.push({period: {start, end: fy.period.end, type: 'Q'}, available: true, value: fy.value - inYear.reduce((a, f) => a + f.value, 0), unit: fy.unit,
      calculation: {formula: 'FY - (Q1 + Q2 + Q3)', method: 'FM-4'}, inputs: [fy.source ?? {derived: fy.calculation}, ...inYear.map(f => f.source ?? {derived: f.calculation})]});
  }
  return out.sort((a, b) => a.period.end.localeCompare(b.period.end) || a.period.type.localeCompare(b.period.type));
}

// Trailing twelve months from the latest four contiguous quarters; else the latest fiscal year
// if it is the most recent period; else unavailable with the reason.
export function ttm(series, cutoff) {
  const q = series.filter(f => f.available && f.period.type === 'Q');
  const last4 = q.slice(-4);
  const fy = series.filter(f => f.available && f.period.type === 'FY').at(-1);
  const contiguous = last4.length === 4 && last4.every((f, i) => i === 0 || Math.abs(days(last4[i - 1].period.end, f.period.start) - 2) <= 1);
  const latestEnd = [last4.at(-1)?.period.end, fy?.period.end].filter(Boolean).sort().at(-1);
  if (latestEnd && stale(latestEnd, cutoff)) return {available: false, reason: `Latest filed period ends ${latestEnd}, more than ${MAX_AGE_DAYS} days before the cutoff`};
  if (contiguous && (!fy || last4[3].period.end >= fy.period.end))
    return {available: true, value: last4.reduce((a, f) => a + f.value, 0), unit: last4[0].unit, period: {start: last4[0].period.start, end: last4[3].period.end, type: 'TTM'},
      calculation: {formula: 'sum of the last 4 quarters', method: 'FM-4'}, inputs: last4.map(f => f.source ?? {derived: f.calculation})};
  if (fy && (!q.length || fy.period.end >= q.at(-1).period.end)) return {...fy, period: {...fy.period, type: 'TTM'}, note: 'Latest fiscal year'};
  return {available: false, reason: q.length ? 'Fewer than four contiguous quarters filed' : 'No annual or quarterly values filed'};
}

// Latest instant value (balance sheet) as of the cutoff.
export function latestInstant(series, cutoff) {
  const last = series.filter(f => f.available).at(-1);
  if (!last) return {available: false, reason: 'Not reported'};
  if (stale(last.period.end, cutoff)) return {available: false, reason: `Latest value is for ${last.period.end}, more than ${MAX_AGE_DAYS} days before the cutoff`};
  return last;
}
