// Temporary (FIN-1 testing; removed before merge): build the finance panel from real SEC filings.
import fs from 'node:fs';
import {buildStatements} from '../lib/statements.mjs';
import {valuation} from '../lib/valuation.mjs';
import {financePanel} from '../lib/finance.mjs';
import {loadSectorMap, sectorOf} from '../lib/sector-map.mjs';
import {profileOf, coverShares} from '../sources/edgar.mjs';
const root = new URL('..', import.meta.url).pathname, rj = p => JSON.parse(fs.readFileSync(root + p, 'utf8'));
const fm = rj('config/concepts.json'), fin = rj('config/fin.json'), shareClasses = rj('config/share-classes.json'), sectors = loadSectorMap(root);
const ua = process.env.UA.replace(/\s+/g, ' ').trim(), cutoff = new Date().toISOString();
const [dir, ...pairs] = process.argv.slice(2);
const out = {};
for (const pair of pairs) {
  const [ticker, cik, close] = pair.split(':');
  const facts = JSON.parse(fs.readFileSync(`${dir}/facts-${cik}.json`, 'utf8')), sub = JSON.parse(fs.readFileSync(`${dir}/sub-${cik}.json`, 'utf8'));
  const profile = profileOf(sub, {}), sector = sectorOf(profile, sectors);
  let cover; try { cover = await coverShares(cik, sub, {userAgent: ua}); } catch (e) { cover = {available: false, reason: e.message}; }
  const statements = buildStatements(facts, fm, {cutoff});
  const price = close ? {available: true, close: Number(close), date: '2026-12-15'} : {available: false, reason: 'no price in this test'};
  const val = valuation({statements, price, ticker, sector, shareClasses, cover});
  out[ticker] = {sector: sector.code, sic: profile.sic, finance: financePanel({statements, valuation: val, ticker, shareClasses}, fin)};
}
console.log('FINJSON' + JSON.stringify(out));
// Which share and per-share tags each company files, with its latest fiscal-year value.
for (const pair of pairs) {
  const cik = pair.split(':')[1], facts = JSON.parse(fs.readFileSync(`${dir}/facts-${cik}.json`, 'utf8'));
  for (const [ns, tags] of Object.entries(facts.facts)) for (const [tag, v] of Object.entries(tags)) {
    if (!/Share|Preferred/i.test(tag)) continue;
    for (const [unit, rows] of Object.entries(v.units)) { const fy = rows.filter(r => r.form === '10-K' && r.fp === 'FY'); const l = fy.at(-1);
      if (l && l.end >= '2023-01-01') console.log('TAG', cik, `${ns}:${tag}`, unit, l.start ?? '', l.end, l.val, fy.length); }
  }
}
