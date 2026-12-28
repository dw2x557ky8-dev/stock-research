// Tiingo end-of-day prices (free account: personal and internal use, no redistribution).
// The key comes from TIINGO_API_KEY and is sent as a header, so it never appears in recorded URLs.
import {createHash} from 'node:crypto';

export const pricesUrl = (ticker, startDate) => `https://api.tiingo.com/tiingo/daily/${encodeURIComponent(ticker.toLowerCase())}/prices?startDate=${startDate}`;

export async function getPrices(ticker, {apiKey, startDate = '1990-01-01', fetch = globalThis.fetch, now = () => new Date()} = {}) {
  apiKey = String(apiKey ?? '').trim();
  if (!apiKey) throw Error('TIINGO_API_KEY is not set');
  const url = pricesUrl(ticker, startDate);
  const r = await fetch(url, {headers: {authorization: `Token ${apiKey}`, 'content-type': 'application/json'}});
  if (r.status === 404) return {rows: [], artifact: {url, retrieved_at: now().toISOString()}, reason: `Tiingo has no prices for ${ticker}`};
  if (!r.ok) {   // Tiingo says in words which of its limits was reached
    let said = await r.text?.().catch(() => '') ?? '';
    try { said = JSON.parse(said).detail ?? said; } catch { /* plain text */ }
    said = String(said).replace(/\s+/g, ' ').replace(/^Error: /, '').slice(0, 200);
    throw Error(`Tiingo answered ${r.status} for ${ticker}${said ? `: ${said}` : ''}`);
  }
  const bytes = Buffer.from(await r.arrayBuffer());
  return {rows: JSON.parse(bytes), artifact: {url, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, retrieved_at: now().toISOString()}};
}

// Price history kept between builds (price-history/1), so a build downloads only the days since the
// last one: the free account also caps monthly bandwidth, and full histories used it up (2026-12-23).
// The whole history is read again every REFRESH_DAYS, or when the kept rows no longer line up.
export const REFRESH_DAYS = 60;
const OVERLAP_DAYS = 10;
const DAY = 864e5;
const dayOf = r => String(r.date).slice(0, 10);
const keep = r => ({date: dayOf(r), close: r.close, adjClose: r.adjClose, divCash: r.divCash ?? 0, splitFactor: r.splitFactor ?? 1, volume: r.volume});

// Joins newer rows to a kept history. A dividend or split restates every earlier adjusted close by one
// factor, read from the first day both have. Undefined when they share no day.
export function joinRows(old, fresh) {
  const before = new Map(old.map(r => [r.date, r])), first = fresh.find(r => before.has(r.date));
  if (!first) return undefined;
  const same = before.get(first.date);
  // A different raw close on a shared day is a correction: read the history again rather than patch it.
  if (Math.abs(same.close / first.close - 1) > 1e-6) return undefined;
  const factor = first.adjClose / same.adjClose, restated = Math.abs(factor - 1) > 1e-9;
  return [...old.filter(r => r.date < first.date).map(r => restated ? {...r, adjClose: r.adjClose * factor} : r), ...fresh.filter(r => r.date >= first.date)];
}

// Whether a kept history can have anything new to download. A weekday's prices count as ready at 23:30
// UTC. Nothing is new when the last weekday is already kept, or when Tiingo was asked at least three
// hours after it was ready and had no row for it (a market holiday).
export function upToDate(have, now) {
  const ready = new Date(now);
  ready.setUTCHours(23, 30, 0, 0);
  while (ready > now || ready.getUTCDay() % 6 === 0) ready.setUTCDate(ready.getUTCDate() - 1);
  return have.rows.at(-1).date >= ready.toISOString().slice(0, 10) || Date.parse(have.artifact?.retrieved_at) >= +ready + 3 * 36e5;
}

// stored: an earlier result's `history`. Returns {rows, artifact, history} like getPrices; when Tiingo
// refuses, the kept rows come back with `stale` saying why. Throws only when there is nothing kept.
export async function updatePrices(ticker, stored, opts = {}) {
  const now = opts.now ?? (() => new Date());
  const have = stored?.format === 'price-history/1' && stored.rows.length ? stored : undefined;
  const full = async () => {
    const r = await getPrices(ticker, opts), rows = r.rows.map(keep);
    return {...r, rows, ...(rows.length ? {history: {format: 'price-history/1', ticker, full_at: now().toISOString(), artifact: r.artifact, rows}} : {})};
  };
  if (!have) return full();
  if (upToDate(have, now())) return {rows: have.rows, artifact: have.artifact, history: have};
  try {
    if (now() - Date.parse(have.full_at) < REFRESH_DAYS * DAY) {
      const from = new Date(Date.parse(have.rows.at(-1).date) - OVERLAP_DAYS * DAY).toISOString().slice(0, 10);
      const r = await getPrices(ticker, {...opts, startDate: from}), rows = joinRows(have.rows, r.rows.map(keep));
      if (rows) return {rows, artifact: r.artifact, history: {...have, artifact: r.artifact, rows}};
    }
    const r = await full();
    if (r.rows.length) return r;
    throw Error(r.reason ?? `Tiingo sent no prices for ${ticker}`);
  } catch (e) { return {rows: have.rows, artifact: have.artifact, history: have, stale: e.message}; }
}
