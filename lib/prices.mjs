// Daily price checks and the values pages need (docs/ARCHITECTURE.md sections 4 and 5).
const BIG_MOVE = 0.4;        // flag a daily move over 40% that no split explains
const ADJ_DRIFT = 0.01;      // adjusted/raw ratio may only move on dividend or split days

// rows: Tiingo rows {date, close, adjClose, divCash, splitFactor, ...}. Returns accepted rows
// (date as YYYY-MM-DD, before the cutoff), rejected rows with reasons, and flags.
export function checkPrices(rows, {cutoff} = {}) {
  const accepted = [], rejected = [], flags = [];
  const seen = new Set();
  for (const raw of rows ?? []) {
    const date = String(raw.date ?? '').slice(0, 10);
    const bad = !/^\d{4}-\d\d-\d\d$/.test(date) ? 'bad date'
      : !(raw.close > 0) || !(raw.adjClose > 0) ? 'non-positive or missing price'
      : seen.has(date) ? 'duplicate date' : null;
    if (bad) { rejected.push({date, reason: bad}); continue; }
    if (cutoff && date >= cutoff.slice(0, 10)) continue;
    seen.add(date);
    accepted.push({date, close: raw.close, adj_close: raw.adjClose, dividend: raw.divCash ?? 0, split: raw.splitFactor ?? 1, volume: raw.volume});
  }
  accepted.sort((a, b) => a.date.localeCompare(b.date));
  for (let i = 1; i < accepted.length; i++) {
    const [p, c] = [accepted[i - 1], accepted[i]];
    const move = c.close * c.split / p.close - 1;
    if (Math.abs(move) > BIG_MOVE) flags.push({date: c.date, check: 'big-move', detail: `${(move * 100).toFixed(1)}% in one day`});
    const drift = (c.adj_close / c.close) / (p.adj_close / p.close) - 1;
    if (Math.abs(drift) > ADJ_DRIFT && c.dividend === 0 && c.split === 1) flags.push({date: c.date, check: 'adjustment', detail: `adjusted/raw ratio moved ${(drift * 100).toFixed(2)}% with no dividend or split`});
  }
  return {rows: accepted, rejected, flags};
}

const sourceOf = (artifact, date) => ({publisher: 'Tiingo', kind: 'eod', date, url: artifact?.url, ...(artifact?.sha256 ? {artifact_sha256: artifact.sha256} : {}), retrieved_at: artifact?.retrieved_at});

export function latestPrice(checked, artifact) {
  const last = checked.rows.at(-1);
  if (!last) return {available: false, reason: 'No prices before the cutoff'};
  return {available: true, date: last.date, close: last.close, adj_close: last.adj_close, currency: 'USD', source: sourceOf(artifact, last.date)};
}

// Last close on or before a date (for valuations at a fiscal year end).
export function closeOn(checked, date) {
  let hit;
  for (const r of checked.rows) { if (r.date > date) break; hit = r; }
  return hit && (Date.parse(date) - Date.parse(hit.date)) <= 7 * 864e5 ? hit : undefined;
}

// Total return (adjusted close) over 1, 3 and 5 years, annualized beyond one year.
export function totalReturns(checked, artifact) {
  const last = checked.rows.at(-1), out = {};
  for (const years of [1, 3, 5]) {
    const key = `${years}y`;
    if (!last) { out[key] = {available: false, reason: 'No prices'}; continue; }
    const d = new Date(last.date); d.setUTCFullYear(d.getUTCFullYear() - years);
    const from = closeOn(checked, d.toISOString().slice(0, 10));
    if (!from) { out[key] = {available: false, reason: `Less than ${years} year${years > 1 ? 's' : ''} of prices`}; continue; }
    const total = last.adj_close / from.adj_close;
    out[key] = {available: true, value: Number(((years === 1 ? total - 1 : total ** (1 / years) - 1) * 100).toFixed(2)), unit: years === 1 ? 'percent' : 'percent a year',
      period: {start: from.date, end: last.date}, calculation: {formula: years === 1 ? 'adj_close(end) / adj_close(start) - 1' : '(adj_close(end) / adj_close(start))^(1/years) - 1', method: 'VAL-1'},
      inputs: [sourceOf(artifact, from.date), sourceOf(artifact, last.date)]};
  }
  return out;
}
