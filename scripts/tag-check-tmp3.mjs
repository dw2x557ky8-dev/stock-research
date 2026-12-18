// Temporary: compare main and the PR branch on every tracked company's companyfacts.
import fs from 'node:fs';
const ua = process.env.UA.replace(/\s+/g, ' ').trim();
const get = async u => { await new Promise(r => setTimeout(r, 250)); const r = await fetch(u, {headers: {'User-Agent': ua}}); if (!r.ok) throw Error(`${r.status} ${u}`); return r.json(); };
const tickers = JSON.parse(fs.readFileSync('new/config/coverage.json')).companies.map(c => c.ticker);
const map = Object.values(await get('https://www.sec.gov/files/company_tickers.json'));
const load = async dir => ({build: (await import(`../${dir}/lib/statements.mjs`)).buildStatements, fm: JSON.parse(fs.readFileSync(`${dir}/config/concepts.json`))});
const A = await load('old'), B = await load('new');
const cutoff = '2026-12-18T00:00:00Z';
const show = f => f?.available ? `${f.period.end}=${(f.value / 1e6).toFixed(0)}M ${f.source?.concept?.replace('us-gaap:', '') ?? f.calculation?.formula}` : `n/a`;
for (const t of tickers) {
  const row = map.find(m => m.ticker === t.replace('-', '.') || m.ticker === t.replace('-', '') || m.ticker === t);
  if (!row) { console.log(t, 'no cik'); continue; }
  const cf = await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(row.cik_str).padStart(10, '0')}.json`);
  const a = A.build(cf, A.fm, {cutoff}), b = B.build(cf, B.fm, {cutoff});
  const out = [];
  for (const line of ['debt_current', 'debt_noncurrent', 'total_assets', 'total_liabilities']) {
    const sa = a.lines[line].series.filter(f => f.available), sb = b.lines[line].series.filter(f => f.available);
    const added = sb.filter(f => !sa.some(x => x.period.end === f.period.end));
    if (added.length || show(a.lines[line].latest) !== show(b.lines[line].latest))
      out.push(`  ${line}: latest ${show(a.lines[line].latest)} -> ${show(b.lines[line].latest)}; ${added.length} new dates (${added.slice(-3).map(show).join(', ')})`);
  }
  const ca = a.checks.filter(c => !c.ok).map(c => c.id), cb = b.checks.filter(c => !c.ok).map(c => c.id);
  if (ca.join() !== cb.join()) out.push(`  failed checks: ${ca.join(' ')} -> ${cb.join(' ')}`);
  console.log(`${t}: ${out.length ? 'CHANGED' : 'no change'}`); out.forEach(l => console.log(l));
}
