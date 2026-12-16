// Temporary (FIN-1 testing; removed before merge): finance panel and preferred-stock freshness on real filings.
import fs from 'node:fs';
import {buildStatements} from '../lib/statements.mjs';
import {valuation} from '../lib/valuation.mjs';
import {financePanel} from '../lib/finance.mjs';
import {loadSectorMap, sectorOf} from '../lib/sector-map.mjs';
import {profileOf} from '../sources/edgar.mjs';
const root = new URL('..', import.meta.url).pathname, rj = p => JSON.parse(fs.readFileSync(root + p, 'utf8'));
const fm = rj('config/concepts.json'), fin = rj('config/fin.json'), shareClasses = rj('config/share-classes.json'), sectors = loadSectorMap(root);
const cutoff = new Date().toISOString();
const [dir, ...pairs] = process.argv.slice(2);
const out = {};
for (const pair of pairs) {
  const [ticker, cik, close] = pair.split(':');
  const facts = JSON.parse(fs.readFileSync(`${dir}/facts-${cik}.json`, 'utf8')), sub = JSON.parse(fs.readFileSync(`${dir}/sub-${cik}.json`, 'utf8'));
  const profile = profileOf(sub, {}), sector = sectorOf(profile, sectors);
  const statements = buildStatements(facts, fm, {cutoff});
  const price = close ? {available: true, close: Number(close), date: '2026-12-15'} : {available: false, reason: 'no price in this test'};
  const val = valuation({statements, price, ticker, sector, shareClasses, cover: {available: false}});
  out[ticker] = {sector: sector.code, pref: statements.lines.preferred_stock.series.filter(f => f.available).slice(-3).map(f => [f.period.end, f.value]), finance: financePanel({statements, valuation: val, ticker, shareClasses}, fin)};
}
console.log('FINJSON' + JSON.stringify(out));
for (const f of fs.readdirSync(dir).filter(f => f.startsWith('facts-'))) {
  const facts = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
  const st = buildStatements(facts, fm, {cutoff});
  const pr = st.lines.preferred_stock.series.filter(x => x.available);
  console.log('PREF', f, facts.entityName, pr.length ? `${pr.at(-1).period.end} ${pr.at(-1).value}` : 'none', st.checks.filter(c => !c.ok).map(c => c.id).join(' '));
}
for (const cik of ['0000019617', '0000070858', '0000072971']) {
  const facts = JSON.parse(fs.readFileSync(`${dir}/facts-${cik}.json`, 'utf8'));
  for (const [ns, tags] of Object.entries(facts.facts)) for (const [tag, v] of Object.entries(tags)) {
    if (!/^Preferred|StockholdersEquity$/.test(tag)) continue;
    for (const [unit, rows] of Object.entries(v.units)) { if (unit !== 'USD') continue; const l = rows.filter(r => !r.start).at(-1);
      if (l) console.log('PTAG', cik, `${ns}:${tag}`, l.end, l.val, l.form, rows.length); }
  }
}
// rerun
