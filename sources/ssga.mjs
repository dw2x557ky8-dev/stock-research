// SPDR S&P 500 ETF Trust (SPY) daily holdings from State Street: every S&P 500 member with its
// weight and the shares the fund holds. Public file, no key.
import {createHash} from 'node:crypto';
import {readFirstSheet} from '../lib/xlsx.mjs';

export const SPY_HOLDINGS_URL = 'https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spy.xlsx';

const MONTHS = {jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'};

// Rows of the sheet -> {as_of, holdings: [{name, ticker, identifier, weight, shares_held}], skipped}.
// Throws when the file does not look like the holdings file, so a changed layout stops the batch.
export function parseHoldings(rows) {
  const asOf = rows.slice(0, 10).map(r => String(r?.[1] ?? '')).map(s => s.match(/As of (\d{1,2})-(\w{3})-(\d{4})/)).find(Boolean);
  if (!asOf || !MONTHS[asOf[2].toLowerCase()]) throw Error('SPY holdings: no "As of" date in the header');
  const head = rows.findIndex(r => r?.[0] === 'Name' && r?.[1] === 'Ticker');
  if (head < 0) throw Error('SPY holdings: no Name/Ticker header row');
  const cols = Object.fromEntries(rows[head].map((h, i) => [h, i]));
  for (const k of ['Name', 'Ticker', 'Identifier', 'Weight', 'Shares Held']) if (cols[k] === undefined) throw Error(`SPY holdings: no "${k}" column`);
  const holdings = [], skipped = [];
  for (const r of rows.slice(head + 1)) {
    if (!r || r.every(v => v === undefined || v === null)) break;
    const h = {name: String(r[cols.Name] ?? '').replace(/\s+/g, ' ').trim(), ticker: String(r[cols.Ticker] ?? '').trim().toUpperCase().replace(/[./]/g, '-'), identifier: String(r[cols.Identifier] ?? ''), weight: r[cols.Weight], shares_held: r[cols['Shares Held']]};
    if (!h.ticker || h.ticker === '-' || typeof h.weight !== 'number' || !(h.shares_held > 0)) { skipped.push(h); continue; }
    holdings.push(h);
  }
  const total = holdings.reduce((a, h) => a + h.weight, 0);
  if (holdings.length < 490 || holdings.length > 520) throw Error(`SPY holdings: ${holdings.length} rows, expected about 500`);
  if (total < 98 || total > 100.5) throw Error(`SPY holdings: weights add to ${total.toFixed(2)}%, expected about 100%`);
  return {as_of: `${asOf[3]}-${MONTHS[asOf[2].toLowerCase()]}-${asOf[1].padStart(2, '0')}`, holdings, skipped, weight_total: Number(total.toFixed(6))};
}

export async function getSpyHoldings({fetch = globalThis.fetch, now = () => new Date()} = {}) {
  const r = await fetch(SPY_HOLDINGS_URL, {headers: {'user-agent': 'Mozilla/5.0 (research build)'}});
  if (!r.ok) throw Error(`State Street answered ${r.status} for the SPY holdings file`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.subarray(0, 2).toString() !== 'PK') throw Error('State Street returned something that is not an xlsx file');
  return {...parseHoldings(readFirstSheet(bytes)), artifact: {url: SPY_HOLDINGS_URL, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, retrieved_at: now().toISOString()}};
}
