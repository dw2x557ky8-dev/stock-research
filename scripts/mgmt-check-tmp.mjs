// Temporary: print MGMT-1 results for every built company and take screenshots. Removed before merge (run 4).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {chromium} = require(path.join(process.env.NODE_PATH, 'playwright'));
const dist = path.resolve('dist'), out = path.resolve('tmp/mgmt');
fs.mkdirSync(out, {recursive: true});
const results = {};
for (const f of fs.readdirSync(path.join(dist, 'data/companies'))) {
  const c = JSON.parse(fs.readFileSync(path.join(dist, 'data/companies', f)));
  const m = c.part3?.management;
  results[c.ticker] = m ? {summary: m.summary, window: m.window, splits: m.splits, checks: Object.fromEntries(Object.entries(m.checks).map(([k, x]) => [k,
    x.available ? {pass: x.pass, value: x.value, unit: x.unit, note: x.note, inputs: k === 'buybacks' ? x.inputs : undefined} : {reason: x.reason, note: x.note}]))} : {none: c.part3?.finance ? 'finance company' : 'no management block'};
}
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json'};
const server = http.createServer((q, r) => { const p = path.join(dist, decodeURIComponent(q.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0]));
  fs.readFile(p, (e, b) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, {'content-type': types[path.extname(p)] ?? 'application/octet-stream'}); r.end(b); } }); }).listen(8765);
const browser = await chromium.launch();
for (const [name, opts] of [['desktop', {viewport: {width: 1280, height: 900}, deviceScaleFactor: 2}], ['phone', {viewport: {width: 390, height: 844}, deviceScaleFactor: 3, isMobile: true, hasTouch: true}]]) {
  const page = await browser.newPage(opts);
  for (const t of ['AAPL', 'MSFT', 'NVDA', 'TJX', 'MP']) {
    if (!fs.existsSync(path.join(dist, 'data/companies', `${t}.json`))) continue;
    await page.goto(`http://localhost:8765/#/company/${t}`);
    await page.waitForSelector('details[data-part]', {timeout: 20000}).catch(() => {});
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { if (d.hasAttribute('data-part')) d.open = true; }));
    const h = page.locator('h3', {hasText: 'Management'}).first();
    if (!(await h.count())) continue;
    await h.scrollIntoViewIfNeeded();
    const box = await page.evaluate(() => { const h = [...document.querySelectorAll('h3')].find(x => x.textContent.startsWith('Management'));
      let e = h, bottom = h.getBoundingClientRect().bottom; for (let i = 0; i < 3 && e.nextElementSibling; i++) { e = e.nextElementSibling; bottom = e.getBoundingClientRect().bottom; }
      const top = h.getBoundingClientRect().top; return {x: 0, y: top + window.scrollY - 8, width: document.documentElement.clientWidth, height: bottom - top + 16}; });
    await page.screenshot({path: path.join(out, `mgmt-${name}-${t}.png`), clip: box, fullPage: true});
  }
  await page.close();
}
await browser.close(); server.close();
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([t, r]) => [t, r.summary ?? r.none]))));
