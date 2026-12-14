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
