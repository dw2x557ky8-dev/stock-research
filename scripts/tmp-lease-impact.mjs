// Temporary: what Micron's latest 10-K says about operating lease liabilities.
import {getJson} from '../sources/edgar.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const subs = (await getJson('https://data.sec.gov/submissions/CIK0000723125.json', {userAgent: ua})).json.filings.recent;
const i = subs.form.indexOf('10-K'), acc = subs.accessionNumber[i].replace(/-/g, ''), doc = subs.primaryDocument[i];
console.log('ROW|10-K', subs.filingDate[i], doc);
const r = await fetch(`https://www.sec.gov/Archives/edgar/data/723125/${acc}/${doc}`, {headers: {'user-agent': ua}});
const t = (await r.text()).replace(/<[^>]+>/g, ' ').replace(/&#160;|&nbsp;/g, ' ').replace(/&#\d+;/g, ' ').replace(/\s+/g, ' ');
for (const m of t.matchAll(/operating lease liabilit/gi)) console.log('ROW|...' + t.slice(Math.max(0, m.index - 250), m.index + 250));
const x = await fetch(`https://www.sec.gov/Archives/edgar/data/723125/${acc}/${doc.replace('.htm', '_htm.xml')}`, {headers: {'user-agent': ua}});
const xml = await x.text();
for (const m of xml.matchAll(/<([\w-]+:\w*Lease\w*Liabilit\w*)[^>]*contextRef="([^"]+)"[^>]*>([^<]*)</g)) console.log('ROW|xbrl', m[1], m[2], m[3]);
