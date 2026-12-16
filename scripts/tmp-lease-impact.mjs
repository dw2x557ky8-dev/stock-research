// Temporary: every lease-liability concept META and MU file near the dates that came out unavailable.
import {getJson, TICKERS_URL, companyFactsUrl, resolveCompany} from '../sources/edgar.mjs';
const ua = process.env.SEC_USER_AGENT.replace(/\s+/g, ' ').trim();
const tickers = (await getJson(TICKERS_URL, {userAgent: ua})).json;
for (const [ticker, dates] of [['META', ['2020-12-31', '2021-12-31']], ['MU', ['2025-08-28', '2026-09-03', '2026-05-28']]]) {
  const r = resolveCompany(tickers, ticker);
  const facts = (await getJson(companyFactsUrl(r.cik), {userAgent: ua})).json;
  for (const [ns, cs] of Object.entries(facts.facts)) for (const [c, v] of Object.entries(cs)) {
    if (!/Lease.*Liabilit|LeaseLiabilit/i.test(c) || /Payment|Payments|Due|Undiscounted|Discount|Rate|Term|Cost|Expense|RightOfUse/i.test(c)) continue;
    const rows = (v.units.USD ?? []).filter(x => dates.includes(x.end) || x.end > '2026-01-01');
    for (const x of rows) console.log(`ROW|${ticker}|${ns}:${c}|${x.end}|${x.val}|${x.form}|${x.fy}${x.fp}|${x.filed}`);
  }
}
