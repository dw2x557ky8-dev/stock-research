// Temporary: print the balance sheet of a company's latest 10-Q as text.
const ua = process.env.UA.replace(/\s+/g, ' ').trim();
const get = async u => { await new Promise(r => setTimeout(r, 300)); const r = await fetch(u, {headers: {'User-Agent': ua}}); if (!r.ok) throw Error(`${r.status} ${u}`); return r.text(); };
for (const [cik, t] of [[1045810, 'NVDA'], [920760, 'LEN']]) {
  const sub = JSON.parse(await get(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`)).filings.recent;
  const i = sub.form.findIndex(f => f === '10-Q');
  const acc = sub.accessionNumber[i].replaceAll('-', ''), base = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/`;
  console.log(`\n===== ${t} ${sub.form[i]} ${sub.accessionNumber[i]} period ${sub.reportDate[i]} filed ${sub.filingDate[i]}`);
  const fs = await get(base + 'FilingSummary.xml');
  const reps = [...fs.matchAll(/<Report[^>]*>([\s\S]*?)<\/Report>/g)].map(m => m[1]);
  for (const r of reps) {
    const name = r.match(/<LongName>(.*?)<\/LongName>/)?.[1] ?? '', file = r.match(/<HtmlFileName>(.*?)<\/HtmlFileName>/)?.[1];
    if (!/balance sheet|financial condition|financial position/i.test(name) || /parenthetical/i.test(name) || !file) continue;
    if (!/Statements/.test(r.match(/<MenuCategory>(.*?)<\/MenuCategory>/)?.[1] ?? '') && t !== 'NVDA') continue;
    console.log(`--- ${name} (${file})`);
    const html = await get(base + file);
    const rows = [...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(m => m[0].replace(/<[^>]+>/g, '|').replace(/&#160;|&nbsp;/g, ' ').replace(/\s+/g, ' ').replace(/(\|\s*)+/g, '|').trim());
    console.log(rows.join('\n'));
    if (t === 'NVDA' && !/^.*statements/i.test(name)) {}
  }
}
