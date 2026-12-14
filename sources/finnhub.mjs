// Finnhub recommendation trends (free tier): monthly counts of analyst strong buy, buy, hold, sell
// and strong sell. The key comes from FINNHUB_API_KEY and is sent as a header, so it never appears
// in recorded URLs. Shown with its source and month; never used in any value or verdict.
import {createHash} from 'node:crypto';

export const recommendationUrl = ticker => `https://finnhub.io/api/v1/stock/recommendation?symbol=${encodeURIComponent(ticker.replace(/-/g, '.'))}`;

export async function getRecommendations(ticker, {apiKey, fetch = globalThis.fetch, now = () => new Date()} = {}) {
  apiKey = String(apiKey ?? '').trim();
  if (!apiKey) return {available: false, reason: 'No Finnhub API key configured (FINNHUB_API_KEY)'};
  const url = recommendationUrl(ticker);
  const r = await fetch(url, {headers: {'x-finnhub-token': apiKey}});
  if (!r.ok) return {available: false, reason: `Finnhub answered ${r.status} for ${ticker}`};
  const bytes = Buffer.from(await r.arrayBuffer());
  let rows;
  try { rows = JSON.parse(bytes); } catch { return {available: false, reason: 'Finnhub returned something that is not JSON'}; }
  return {available: true, rows, artifact: {url, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, retrieved_at: now().toISOString()}};
}

// Latest quote (free tier, 60 calls a minute): c = last price (the close after the session), t = its time.
export const quoteUrl = ticker => `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(ticker.replace(/-/g, '.'))}`;
export async function getQuote(ticker, {apiKey, fetch = globalThis.fetch, now = () => new Date()} = {}) {
  apiKey = String(apiKey ?? '').trim();
  if (!apiKey) return {available: false, reason: 'No Finnhub API key configured (FINNHUB_API_KEY)'};
  const r = await fetch(quoteUrl(ticker), {headers: {'x-finnhub-token': apiKey}});
  if (!r.ok) return {available: false, reason: `Finnhub answered ${r.status} for ${ticker}`};
  let q;
  try { q = await r.json(); } catch { return {available: false, reason: 'Finnhub returned something that is not JSON'}; }
  if (!(q?.c > 0) || !(q.t > 0)) return {available: false, reason: `Finnhub has no price for ${ticker}`};
  return {available: true, price: q.c, previous_close: q.pc, time: new Date(q.t * 1000).toISOString(), retrieved_at: now().toISOString()};
}
