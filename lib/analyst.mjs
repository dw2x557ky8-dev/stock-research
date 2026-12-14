// Analyst buy/hold/sell ratio (P1-1) from Finnhub's monthly recommendation counts. Strictly checked;
// kept out of every valuation and verdict.
const KEYS = ['strongBuy', 'buy', 'hold', 'sell', 'strongSell'];
export const MAX_AGE_DAYS = 75;   // the latest month must be this recent, or the ratio is stale

// fetched: getRecommendations result. ticker: the ticker asked for.
export function analystRatio(fetched, {ticker, cutoff} = {}) {
  if (!fetched?.available) return {available: false, reason: fetched?.reason ?? 'Not fetched'};
  const rows = fetched.rows;
  if (!Array.isArray(rows)) return {available: false, reason: 'Finnhub returned an unexpected shape'};
  if (!rows.length) return {available: false, reason: `Finnhub has no analyst recommendations for ${ticker}`};
  const bad = rows.find(r => !/^\d{4}-\d\d-\d\d$/.test(r?.period ?? '') || KEYS.some(k => !Number.isInteger(r[k]) || r[k] < 0));
  if (bad) return {available: false, reason: `Finnhub row ${JSON.stringify(bad).slice(0, 120)} failed the checks (date and whole, non-negative counts)`};
  const usable = rows.filter(r => !cutoff || r.period < cutoff.slice(0, 10)).sort((a, b) => b.period.localeCompare(a.period));
  const last = usable[0];
  if (!last) return {available: false, reason: 'No month before the cutoff'};
  const age = ((cutoff ? Date.parse(cutoff) : Date.now()) - Date.parse(last.period)) / 864e5;
  if (age > MAX_AGE_DAYS) return {available: false, reason: `Latest month ${last.period} is more than ${MAX_AGE_DAYS} days old`};
  const total = KEYS.reduce((a, k) => a + last[k], 0);
  if (!total) return {available: false, reason: `No analysts counted for ${last.period}`};
  const buy = last.strongBuy + last.buy, sell = last.sell + last.strongSell;
  const source = {publisher: 'Finnhub', kind: 'recommendation-trends', month: last.period, url: fetched.artifact.url, artifact_sha256: fetched.artifact.sha256, retrieved_at: fetched.artifact.retrieved_at};
  return {available: true, value: Number((buy / total * 100).toFixed(1)), unit: 'percent', period: {end: last.period, type: 'M'},
    counts: Object.fromEntries(KEYS.map(k => [k, last[k]])), buy, hold: last.hold, sell, total,
    calculation: {formula: '(strong buy + buy) / all ratings, latest month', method: 'P1-1'}, source,
    history: usable.slice(0, 12).reverse().map(r => ({month: r.period, buy: r.strongBuy + r.buy, hold: r.hold, sell: r.sell + r.strongSell})),
    note: 'Third-party analyst opinion, shown for context only; it is not used in any fair value or verdict.'};
}
