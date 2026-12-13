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
  if (!r.ok) throw Error(`Tiingo answered ${r.status} for ${ticker}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  return {rows: JSON.parse(bytes), artifact: {url, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, retrieved_at: now().toISOString()}};
}
