// Research site: renders the JSON written by scripts/run.mjs. Routes: #/, #/company/TICKER, #/sector/ID.
// Layout rules (Joshua, 2026-12-27): the answer opens the page, everything below is a row that opens in
// place, badges mark only what failed, and nothing opens over the page. Every number's row, or its line
// in a table, says where the number came from (its source, formula and inputs).
import {tidy, byName, bySector, sectorGroups} from './names.js';
import {lineChart, sparkline, redrawIn} from './chart.js';

const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
// A missing file is a 404. Cloudflare Pages answers a missing path with the app page itself
// (status 200, HTML) when the site has no 404.html, so anything that is not JSON counts as missing.
const get = async url => {
  const r = await fetch(url, {cache: 'no-store'});
  if (!r.ok || !/json/.test(r.headers.get('content-type') ?? '')) throw Object.assign(Error(r.ok ? 'not found' : `${r.status}`), {status: r.ok ? 404 : r.status});
  return r.json();
};

// ---------- numbers and dates ----------
function money(v) {
  if (v < 0) return `-${money(-v)}`;
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${v.toLocaleString('en-US', {maximumFractionDigits: 2})}`;
}
const usd = v => `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
const num = v => v.toLocaleString('en-US', {maximumFractionDigits: 2});
const signed = (v, digits) => `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
function fmt(f) {
  const v = f.value;
  switch (f.unit) {
    case 'USD': return money(v);
    case 'USD/shares': return usd(v);
    case 'shares': return v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toLocaleString('en-US');
    case 'ratio': return `${v.toFixed(1)}×`;
    case 'percent': return `${v.toFixed(1)}%`;
    case 'percent a year': return `${v.toFixed(1)}% a year`;
    case 'percentage points': return `${signed(v, 2)} pts`;
    default: return typeof v === 'number' ? num(v) : esc(v);
  }
}
// Chart labels (axis, hover, sparkline high/low) use the same decimals as the filed figures.
const short = (v, unit) => fmt({value: v, unit});
const has = f => !!f && f.available !== false && typeof f.value === 'number';
// A fact as text, or "n/a" ("Loss" for a P/E on a loss). Never a bare blank; the row's body has the reason.
const val = (f, text) => has(f) ? text ?? fmt(f) : `<span class="na">${f?.loss ? 'Loss' : 'n/a'}</span>`;
const change = f => !has(f) ? val(f)
  // P1-3: from a loss, the change is in the metric's own unit ($, $ per share, ×), not percent.
  : f.absolute ? `${f.value >= 0 ? '+' : ''}${fmt(f)}` : f.unit === 'percentage points' ? fmt(f) : `${signed(f.value, 1)}%`;
const day = iso => { if (/^\d{4}(Q\d)?$/.test(iso)) return esc(iso);
  const d = new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso}T12:00:00Z` : iso);
  return isNaN(d) ? esc(iso) : d.toLocaleDateString('en-US', {timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric'}); };
const year = iso => esc(String(iso).slice(0, 4));
const upper = s => s.charAt(0).toUpperCase() + s.slice(1);
const lower = s => /^(On|Quarter|Fiscal)/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
const cap = s => upper(esc(s));
const stop = s => /[.!?]$/.test(s) ? s : `${s}.`;
const p = (html, cls = '') => html ? `<p${cls ? ` class="${cls}"` : ''}>${html}</p>` : '';
const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;

// ---------- where a number came from ----------
// The data's own names in words: no underscores, "last 12 months" for TTM, dates written out.
const plain = s => esc(String(s ?? '').replace(/_/g, ' ').replace(/\bFY\b/g, 'fiscal year').replace(/\b9M\b/g, '9 months').replace(/\badj close\b/g, 'adjusted close').replace(/\s*\(?\bttm\b\)?/gi, ' (last 12 months)').replace(/\b\d{4}-\d\d-\d\d\b/g, day));
function period(q) {
  if (!q?.end) return '';
  if (q.type === 'FY') return `Fiscal year to ${day(q.end)}`;
  if (q.type === 'TTM') return `12 months to ${day(q.end)}`;
  if (q.type === 'Q') return `Quarter to ${day(q.end)}`;
  return q.start ? `${day(q.start)} to ${day(q.end)}` : `On ${day(q.end)}`;
}
function sourceText(s) {
  if (!s) return '';
  if (s.publisher === 'SEC') return `SEC ${s.url ? link(s.url, `${esc(s.form ?? s.kind)} filed ${day(s.filed)}`) : esc(s.form ?? s.kind)}${s.concept ? `, reported as ${esc(s.concept.replace('us-gaap:', ''))}` : ''}`;
  if (s.publisher === 'Tiingo') return `Tiingo closing price, ${day(s.date)}`;
  if (s.publisher === 'macro-dashboard') return `Macro dashboard, series ${esc(s.series)}`;
  if (s.publisher === 'Finnhub') return `Finnhub${s.month ? `, ${day(s.month).replace(/ \d+,/, '')}` : ''}`;
  if (s.publisher === 'CBO') return link(s.canonical ?? s.url, esc(s.vintage ?? 'Congressional Budget Office'));
  if (s.derived) return `${plain(s.derived.formula)}`;
  return esc([s.publisher, s.holdings, s.coverage].filter(Boolean).join(', ')) || esc(JSON.stringify(s));
}
function inputText(i) {
  if (i.publisher) return sourceText(i);
  const amount = typeof i.value === 'number' ? (i.unit === 'percent a year' ? `${num(i.value)}% a year` : i.unit ? fmt(i) : i.value.toLocaleString('en-US', {maximumFractionDigits: 4})) : '';
  const from = i.source ? sourceText(i.source) : i.calculation ? upper(plain(i.calculation.formula)) : '';
  const name = plain(i.name ?? i.ticker ?? '');
  return `${upper(name)}${amount ? `: ${amount}` : i.market_cap ? `: market value ${money(i.market_cap)}, net income ${money(i.net_income_ttm)}` : ''}${i.period?.end && !/\d{4}-\d\d-\d\d/.test(i.name ?? '') ? `, ${lower(period(i.period))}` : ''}${from ? `. ${from}` : ''}`;
}
const bullets = list => `<ul class="inputs">${list.map(x => `<li>${x}</li>`).join('')}</ul>`;
// The full record behind a fact, in words. An unavailable fact gives its reason instead.
function origin(f, {when = true} = {}) {
  if (!f) return '';
  if (!has(f) && f.available === false) return p(stop(plain(f.reason ?? 'Not available')));
  const inputs = f.inputs ?? [];
  return [when && f.period?.end ? p(`${period(f.period)}.`) : '',
    f.source ? p(`${sourceText(f.source)}.`) : '',
    f.calculation ? p(`Worked out as: ${plain(f.calculation.formula)}.`) : '',
    inputs.length > 6 ? more(`${inputs.length} figures used`, bullets(inputs.map(inputText))) : inputs.length ? bullets(inputs.map(inputText)) : '',
    f.superseded ? p(`Filed earlier as ${f.superseded.map(x => `${x.value.toLocaleString('en-US')} (${day(x.filed)})`).join('; ')}.`) : ''].join('');
}
// One line for a table: links to the filings behind a figure, however deep they sit in its inputs.
function filings(f) {
  const seen = new Map();
  const walk = x => { if (!x) return; if (x.publisher === 'SEC' && x.url) seen.set(x.url, x); walk(x.source); (x.inputs ?? []).forEach(walk); };
  walk(f);
  const list = [...seen.values()].map(s => link(s.url, `${esc(s.form ?? 'Filing')}, ${day(s.filed)}`)).join('<br>');
  return list || (f.calculation ? plain(f.calculation.formula) : '');
}

// ---------- building blocks ----------
const CHEVRON = '<svg class="chev" viewBox="0 0 8 12" aria-hidden="true"><path d="M1.5 1l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
// A row: name, value, and what is behind it. The whole row opens it.
const row = (name, value, body, {badge = '', mid = '', cls = '', lazy = ''} = {}) => `<details class="row ${cls}"${lazy ? ` data-lazy="${esc(lazy)}"` : ''}><summary><span class="n">${name}</span>${badge ? `<span class="badge">${esc(badge)}</span>` : ''}${mid}${value ? `<span class="v">${value}</span>` : ''}${CHEVRON}</summary><div class="body">${body}</div></details>`;
const factRow = (name, f, note = '', opts = {}) => row(name, val(f, opts.text), `${p(note)}${origin(f)}`, opts);
const rows = (...list) => `<div class="rows">${list.flat().filter(Boolean).join('')}</div>`;
const section = (title, summary, body, {open = false} = {}) => `<details class="sec"${open ? ' open' : ''}><summary><b>${title}</b><span>${summary}</span>${CHEVRON}</summary><div class="in">${body}</div></details>`;
const more = (title, body) => `<details class="more"><summary>${title}${CHEVRON}</summary>${body}</details>`;
const facts = list => `<dl class="facts">${list.filter(Boolean).map(([k, v, cls = '']) => `<div><dt>${k}</dt><dd class="${cls}">${v}</dd></div>`).join('')}</dl>`;

// Contents built when a row is first opened (metric details with their charts), by key. Charts drawn while
// hidden have no width, so any opened element redraws the charts inside it.
const lazy = new Map();
app.addEventListener('toggle', e => {
  const d = e.target; if (!d.open) return;
  const make = d.dataset.lazy && lazy.get(d.dataset.lazy);
  if (make && !d.dataset.made) { d.dataset.made = '1'; make(d.querySelector('.body')); }
  redrawIn(d);
}, true);

// ---------- the economy: strip on every page, and what matters for one sector ----------
const watch = t => t === 'bad' || t === 'warn' ? t : '';   // only what deserves a second look is colored
const macroList = list => facts(list.map(m => m.available === false ? [esc(m.name ?? m.id), `<span class="na">n/a</span><small>${plain(m.reason)}</small>`]
  : [esc(m.name ?? m.id), `<span class="${watch(m.tone)}">${esc(m.label)}</span>${m.direction ? `<small>${esc(m.direction)}</small>` : ''}`]));
const staleNote = b => b.stale ? p(plain(b.stale.reason), 'alert') : '';
const macroAsOf = b => p(`From the macro dashboard, ${day(b.as_of.cutoff)}.`, 'cap');
function economy(b, extra = '') {
  if (!b?.available) return p(stop(`Not available: ${plain(b?.reason ?? 'no macro snapshot')}`));
  return `${staleNote(b)}${macroList((b.modules ?? []).map(m => m.available ? {name: m.name, label: m.status.label, tone: m.status.tone, direction: m.direction?.label} : {...m, available: false}))}${extra}${macroAsOf(b)}`;
}
const economyLine = b => {
  const m = (b?.modules ?? []).filter(x => x.available), n = m.filter(x => watch(x.status.tone)).length;
  return !m.length ? 'Not available' : n ? `${n} of ${m.length} readings ${n === 1 ? 'needs' : 'need'} watching` : 'Nothing needs watching';
};
function fullBackdrop(b) {
  const rr = b.headlines.recession_risk, ns = b.headlines.nominal_spending;
  const head = (name, f, why) => ({name, ...f, direction: f.available ? why : ''});
  return `<div class="wrap">${staleNote(b)}
    ${macroList([head('Recession risk', rr, rr.explain), head(`Nominal spending against the ${ns.target ?? 4.5}% target`, ns, ns.available ? `${ns.value}% in ${ns.reference}` : '')])}
    <h3>Where things stand</h3>${macroList(b.strip)}
    <h3>Outlook, 3 to 6 months</h3>${macroList(b.outlook.map(o => ({name: o.question ?? o.cell, label: o.verdict, tone: o.tone})))}${macroAsOf(b)}</div>`;
}
function renderStrip(b) {
  const el = document.getElementById('strip'), open = document.getElementById('backdrop-open');
  if (!b?.available) { el.innerHTML = `<div class="view still">Economy: ${plain(b?.reason ?? 'not available')}</div>`; return; }
  const items = b.strip.map(m => `<span class="item">${esc(m.name)} <b class="${watch(m.tone)}">${m.available ? esc(m.label) : 'n/a'}</b></span>`).join('');
  el.innerHTML = `<div class="view" role="button" tabindex="0" aria-expanded="false" aria-controls="backdrop-open" aria-label="Economy, full picture">
      <div class="track">${items}<span class="dup" aria-hidden="true">${items}</span></div></div>`;
  el.querySelector('.track').style.setProperty('--strip-secs', `${Math.max(30, b.strip.length * 5)}s`);
  const view = el.querySelector('.view');
  const toggle = () => {
    const show = open.hidden; open.hidden = !show; view.setAttribute('aria-expanded', show); el.classList.toggle('paused', show);
    if (show) { open.innerHTML = fullBackdrop(b); window.scrollTo(0, 0); }
  };
  view.onclick = toggle;
  view.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
}

// ---------- company: the answer ----------
const NOT_ADVICE = '<p class="nia">For information only. Not investment advice.</p>';
const isare = n => n === 1 ? 'check' : 'checks';
// "3 of 3 checks pass", or what failed or could not be decided.
function tally(checks) {
  const all = Object.values(checks), failed = all.filter(c => c.available && !c.pass).length, open = all.filter(c => !c.available).length;
  if (failed) return `${failed} of ${all.length} ${isare(all.length)} fail${failed === 1 ? 's' : ''}${open ? `, ${open} can’t be decided` : ''}`;
  return open ? `${all.length - open} of ${all.length} checks pass, ${open} can’t be decided` : `${all.length} of ${all.length} checks pass`;
}
function qualityLine(d) {
  const all = Object.values(d.checks), failed = all.filter(c => c.available && !c.pass), open = all.filter(c => !c.available);
  if (failed.length) return `It fails ${failed.length} of ${all.length} checks for a lasting business: ${esc(failed.flatMap(c => (c.failure ?? '').split(', ')).filter(Boolean).map(x => PLAIN_FAILURE[upper(x)] ?? x.toLowerCase()).join(', '))}.`;
  return open.length ? `${open.length} of ${all.length} checks for a lasting business can’t be decided from its filings.` : `It passes all ${all.length} checks for a lasting business.`;
}
const rate = v => `${v.toFixed(1)}%`;
// The fair value estimate is rounded to whole dollars in words (cents under $20); its row has the exact figure.
const about = v => v < 20 ? usd(v) : `$${Math.round(v).toLocaleString('en-US')}`;
const PLAIN_FAILURE = {'Low returns on capital': 'low profit for the money invested', 'Erratic margins': 'unsteady profit margins', 'Shrinking margins': 'shrinking profit margins'};
const riskLine = r => !has(r) ? '' : r.word === 'same' ? 'Its price has tended to move about as much as the market.' : `Its price has tended to fall ${r.word} than the market.`;
// "The $264.38 price is 46% higher. At about $181, the stock would offer the same yearly return as ..."
function valueLine(k) {
  const w = k.worth.value, price = k.return_offered.price, gap = Math.round((price / w - 1) * 100);
  return `The ${usd(price)} price is ${gap === 0 ? 'about the same' : `${Math.abs(gap)}% ${gap > 0 ? 'higher' : 'lower'}`}. ${gap === 0 ? 'There' : `At about ${about(w)}`}, the stock would offer the same yearly return as the typical S&amp;P 500 company.${k.word.word === 'near' && gap !== 0 ? ' Its return is already close to that, so don’t read much into this gap.' : ''}`;
}
function growthLine(o) {
  return Math.abs(o.start_growth - o.long_run) < 0.05 ? `This assumes profit grows about ${o.long_run}% a year from now on.`
    : `This assumes profit ${o.start_growth < 0 ? `shrinks ${rate(-o.start_growth)}` : `grows ${rate(o.start_growth)}`} in the first year, ${o.start_growth > o.long_run ? 'slowing' : 'rising'} to ${o.long_run}% by year ${o.stage_years ?? 10} and staying there.`;
}
// The yearly return at this price beside the typical company's and the Treasury's, as bars.
function returnBars(k, ticker) {
  const list = [[esc(ticker), k.return_offered, 'on'], ['Typical S&amp;P 500 company', k.typical], ['10-year Treasury', k.macro.ten_year]].filter(x => has(x[1])), top = Math.max(...list.map(x => x[1].value));
  return `<h3>Yearly return at this price, if our assumptions hold</h3><dl class="rates">${list.map(([name, f, cls = '']) => `<div class="${cls}"><dt>${name}</dt><dd>${rate(f.value)}</dd><dd class="bar" aria-hidden="true"><i style="width:${Math.max(1, f.value / top * 100).toFixed(1)}%"></i></dd></div>`).join('')}</dl>`;
}
function answer(p3, ticker) {
  const f = p3?.finance, k = p3?.checks;
  if (f) return `<h2 class="verdict">Not covered</h2><p class="why">${stop(plain(f.reason))}</p>${NOT_ADVICE}`;
  if (!k) return '';
  const o = k.return_offered, w = k.worth, quality = p(`${riskLine(k.risk)} ${qualityLine(k.durability)}`, 'why');
  if (!has(o)) return `<h2 class="verdict">No fair value: ${esc(k.state)}</h2><p class="why">${stop(plain(k.reason))}</p>${quality}${NOT_ADVICE}`;
  // A return too high to trust qualifies the headline itself, so it comes before anything else.
  const warn = high => k.warnings.filter(x => (x.id === 'high_return') === high).map(x => p(esc(x.text), 'why warn')).join('');
  const head = has(w) ? `<h2 class="verdict">Fair value: about ${about(w.value)} a share</h2>${warn(true)}${p(valueLine(k), 'why')}${p('This is an estimate for comparing prices. In our tests it did not predict which stocks would do better.', 'why')}`
    : `<h2 class="verdict">About ${rate(o.value)} a year at this price</h2>${warn(true)}${p(`No fair value for now. ${stop(plain(w.reason))}`, 'why')}`;
  return `${head}${warn(false)}${NOT_ADVICE}
    ${returnBars(k, ticker)}${p(growthLine(o), 'why')}${quality}`;
}

// ---------- company: price ----------
function priceChart(points) {
  const sma = points.filter(q => q.length > 3).map(q => [q[0], q[3]]);
  return lineChart({
    label: 'Share price and its 200-day average',
    series: [{name: 'Price', points: points.map(q => [q[0], q[2]])}, {name: '200-day average', points: sma, dash: true, color: 'var(--series-2)'}],
    ranges: [{id: '1y', label: '1Y', years: 1}, {id: '5y', label: '5Y', years: 5}, {id: '10y', label: '10Y', years: 10}], range: '5y',
    format: v => `$${v.toFixed(v < 10 ? 2 : 0)}`,
    empty: 'No price history.',
  });
}
// Day change from the last two daily closes in the build's price data.
function dayChange(c) {
  const [a, b] = c.chart.slice(-2);
  if (!a || !b || Date.parse(b[0]) - Date.parse(a[0]) > 5 * 864e5) return {available: false, reason: 'Fewer than two recent daily closes'};
  return {available: true, value: Number(((b[2] / a[2] - 1) * 100).toFixed(2)), unit: 'percent',
    calculation: {formula: 'last adjusted close / previous adjusted close - 1'},
    inputs: [a, b].map(q => ({name: 'adjusted close', value: q[2], source: {publisher: 'Tiingo', date: q[0]}}))};
}
function pricePart(c) {
  const d = dayChange(c), m = c.chart_method, r = c.returns;
  return `${priceChart(c.chart)}${rows(
    factRow('Change on the day', d, '', {text: has(d) ? `${signed(d.value, 2)}%` : undefined}),
    factRow('1-year return', r['1y'], 'With dividends reinvested.'), factRow('3-year return', r['3y'], 'With dividends reinvested.'), factRow('5-year return', r['5y'], 'With dividends reinvested.'),
    row('About the chart', '', `${p('Tiingo daily closes, adjusted for splits and dividends.')}${m?.sma200_adj ? p(`200-day average: ${stop(esc(m.sma200_adj))}`) : ''}${m?.sampling ? p(stop(cap(m.sampling))) : ''}`))}`;
}

// ---------- company: fair value ----------
// The earnings base, year by year.
function baseTable(b) {
  const line = (name, k, note = '', cls = '') => `<tr class="${cls}"><th scope="row">${name}${note ? `<small>${note}</small>` : ''}</th>${b.years.map(y => `<td>${money(y[k])}</td>`).join('')}</tr>`;
  return `<table class="t steps"><thead><tr><th scope="col">Fiscal year to</th>${b.years.map(y => `<th scope="col">${day(y.end)}</th>`).join('')}</tr></thead><tbody>${line('Net income', 'net_income')}${line('Plus depreciation and amortization', 'depreciation', 'a cost that takes no cash')}
    ${line('Minus upkeep', 'upkeep', 'the smaller of capital spending and depreciation')}${line('Adjusted profit', 'value', '', 'total')}</tbody></table>`;
}
function fairRows(k) {
  const o = k.return_offered, b = k.earnings_base, g = k.growth, t = k.typical, n = k.growth_needed, w = k.worth, r = k.risk, ten = k.macro.ten_year, lr = k.macro.long_run;
  const needed = !has(n) ? undefined : n.value <= 0 ? 'None' : `${n.or_more ? 'Over ' : ''}${rate(n.value)} a year`;
  const held = k.word.held ? p(`We still call its return “${esc(k.word.word)}” typical, because the gap hasn’t passed the line by the extra half point.`) : '';
  const dates = has(t) && has(o) && t.period?.end && t.period.end !== o.price_date ? p(`The typical figure uses prices from ${day(t.period.end)}; this stock’s price is from ${day(o.price_date)}.`) : '';
  return rows(
    factRow('Fair value per share', w, 'The share price at which this stock would offer the same yearly return as the typical S&amp;P 500 company.'),
    k.all_capex_worth && factRow('Fair value if all spending counts as a cost', k.all_capex_worth, 'The same estimate with all spending on equipment and buildings taken off profit, not only enough to replace the yearly wear.'),
    factRow('Yearly return at this price', o, esc(k.rules.return_offered)),
    has(k.all_capex_return) && factRow('Return if all spending counts as a cost', k.all_capex_return, `Spending on equipment and buildings averaged ${num(b.capex_to_depreciation)} times the yearly wear (depreciation) over 3 years. The main figure counts only enough to replace the wear.`),
    row('Typical S&amp;P 500 company', val(t), `${has(t) ? `${p(esc(k.rules.typical))}${has(k.gap) ? p(`This stock offers ${Math.abs(k.gap.value).toFixed(2)} points ${k.gap.value < 0 ? 'less' : 'more'}.`) : ''}${held}${dates}` : ''}${origin(t)}`),
    factRow('Compared with the 10-year Treasury', k.over_treasury, has(ten) ? `The Treasury, a loan to the US government, pays ${ten.value}% a year.` : ''),
    row('Growth we assume at the start', val(g), `${has(g) ? `${p(`We assume profit first grows as fast as sales have. Sales grew ${g.five_year.value}% a year over 5 years.${has(g.trend) ? ` The trend over ${g.trend.years} years is ${g.trend.value}% a year.` : ''} The lower one is used${g.capped ? `, capped at ${g.cap}%` : ''}.`)}${has(lr) ? p(`It moves to ${lr.value}% a year by year ${o.stage_years ?? 10}, the long-run growth forecast for the economy. ${sourceText(lr.source)}.`) : ''}` : ''}${origin(g)}`),
    row('Growth needed to justify this price', val(n, needed), `${has(n) ? p(n.value <= 0 ? `Profit could ${n.or_less ? 'shrink by more than' : 'start out shrinking by'} ${rate(-n.value)} a year and this price would still give the typical return.` : `How fast profit would have to grow at the start for this price to give the typical return. We assume ${has(g) ? rate(g.value) : 'no figure'}.`) : ''}${origin(n)}`),
    row('Average yearly profit, adjusted', val(b), `${has(b) ? `${p('Not the reported profit: the average of the last 3 fiscal years, after the spending needed to keep the business as it is.')}${baseTable(b)}` : ''}${origin(b, {when: false})}`),
    factRow('How it moves with the market', r, has(r) ? `${riskLine(r)} When the S&amp;P 500 fund moved 1%, it moved about ${Math.abs(r.value).toFixed(2)}% ${r.value < 0 ? 'the other' : 'the same'} way on average.` : '', {text: has(r) ? `${r.value.toFixed(2)}×` : undefined}),
    row('How this is worked out', '', [k.rules.earnings, k.rules.growth, k.rules.return_offered, k.rules.wording, k.rules.risk].map(x => p(esc(x))).join('')));
}
const coverage = f => f?.coverage ? `Covers ${f.coverage.members} of ${f.coverage.members_total} members, ${Math.round(f.coverage.share_of_weight_pct)}% of the weight${f.coverage.losses ? `; ${f.coverage.losses} of them had losses` : ''}.` : '';
// Price to earnings: the company against its own past, its sector and the S&P 500, as rows with bars.
function pePart(p3, v) {
  const h = p3?.own_pe, m = p3?.market, own = h?.available ? h.current : v.pe_ttm;
  const values = [own, h?.median, m?.sector, m?.index].filter(has).map(f => f.value), top = Math.max(...values, 0);
  const bar = f => `<span class="bar"><i style="width:${has(f) && f.value > 0 ? Math.max(1, f.value / top * 100).toFixed(1) : 0}%"></i></span>`;
  const pe = (name, f, body, cls = '') => row(name, val(f), body, {mid: bar(f), cls: `pe ${cls}`});
  const cap3 = h?.available ? Math.round(h.p75.value * 3) : 0;
  const ownChart = !h?.available ? '' : lineChart({
    label: 'Price to earnings over the last 5 years against its median and middle half',
    series: [{name: 'P/E', points: h.chart, gapDays: 12}, {name: 'Median', points: h.chart.map(([d]) => [d, h.median.value]), dash: true, color: 'var(--series-2)'}],
    band: {name: 'Middle half', points: h.chart.map(([d]) => [d, h.p25.value, h.p75.value])},
    ranges: [{id: '1y', label: '1Y', years: 1}, {id: '5y', label: '5Y', years: 5}], range: '5y',
    format: x => `${x.toFixed(0)}×`, yCap: cap3, xEnd: h.last_day,
  });
  const hist = m?.available ? m.history.rows : [];
  const marketChart = hist.length < 2 ? '' : lineChart({
    label: 'Price to earnings of the company, the S&P 500 and its sector',
    series: [{name: 'Company', points: hist.filter(r => r[3] != null).map(r => [r[0], r[3]])}, {name: 'S&P 500', points: hist.map(r => [r[0], r[1]]), color: 'var(--series-2)'},
      ...(m.sector_info ? [{name: 'Sector', points: hist.filter(r => r[2] != null).map(r => [r[0], r[2]]), dash: true, color: 'var(--text)'}] : [])],
    format: x => `${x.toFixed(0)}×`,
  });
  const against = (f, what) => !has(f) ? '' : p(Math.round((f.value - 1) * 100) === 0 ? `In line with ${what}.` : `This company is ${Math.abs(Math.round((f.value - 1) * 100))}% ${f.value > 1 ? 'above' : 'below'} ${what}.`);
  const list = [pe('This company', own, `${p('Price over the last four quarters of earnings.')}${origin(own)}`, 'on')];
  list.push(h?.available ? pe('Its 5-year median', h.median, `${ownChart}${p(`The middle half of the last five years ran from ${fmt(h.p25)} to ${fmt(h.p75)}.${h.chart.some(q => q[1] > cap3) ? ` The chart stops at ${cap3}×; higher values came from earnings near zero.` : ''}`)}
      ${p(`${stop(esc(h.note))}${h.splits.length ? ` Splits applied: ${h.splits.map(s => `${day(s.date)}, ${num(s.factor)} for 1`).join('; ')}.` : ''}`)}${origin(h.median)}`)
    : pe('Its 5-year median', undefined, p(stop(plain(h?.reason ?? 'Not in this build')))));
  if (m?.available) list.push(
    pe(m.sector_info ? `${esc(m.sector_info.name)} sector` : 'Its sector', m.sector, `${against(m.vs_sector, 'its sector')}${p(coverage(m.sector))}${m.sector_info ? p(`<a href="#/sector/${esc(m.sector_info.id)}">See the sector</a>`) : ''}${origin(m.sector)}`),
    pe('S&amp;P 500', m.index, `${marketChart}${against(m.vs_index, 'the index')}${p(coverage(m.index))}${origin(m.index)}`));
  else list.push(pe('S&amp;P 500 and its sector', undefined, p(stop(plain(m?.reason ?? 'Not in this build')))));
  return `<h3>Price to earnings</h3>${rows(list)}${h?.available && has(h.rank) ? p(`It was cheaper than this on ${fmt(h.rank)} of trading days in the last five years.`, 'cap') : ''}`;
}
function otherMeasures(v) {
  const s = v.earnings_yield_spread, vs = (f, what) => has(f) ? `${Math.abs(f.value).toFixed(2)} points ${f.value < 0 ? 'below' : 'above'} ${what}` : '';
  return `<h3>Other measures</h3>${rows(
    factRow('Market value', v.market_cap), factRow('Enterprise value', v.enterprise_value, 'Market value plus debt, minus cash.'),
    factRow('Enterprise value to operating income', v.ev_ebit_ttm), factRow('Enterprise value to sales', v.ev_sales_ttm), factRow('Price to book', v.pb),
    factRow('Free cash flow yield', v.fcf_yield_ttm, 'Free cash flow as a share of market value.'),
    s.available ? factRow('Earnings yield', s.earnings_yield, stop(cap([vs(s.vs_10y_nominal, 'the 10-year Treasury'), vs(s.vs_10y_real, 'the inflation-adjusted one')].filter(Boolean).join(', and ')))) : factRow('Earnings yield', s),
    factRow('Dividend yield', v.dividend_yield_ttm))}`;
}

// ---------- company: checks ----------
// What each check shows on its row. A failed check also gets a badge naming the failure.
const CHECK_VALUE = {
  // The average return is always stated, whether the check passes, fails or can't be decided.
  roic: c => c.average_percent == null ? '' : `${c.average_percent.toLocaleString('en-US', {maximumFractionDigits: 1})}%`,
  margins: c => c.pass ? 'Steady' : /erratic/i.test(c.failure) ? `${c.value} pts of wobble` : `${signed(c.trend_points_per_year, 2)} pts a year`,
  debt: c => c.value == null ? 'No free cash flow' : `${num(c.value)} years`,
  value_kept: c => `${usd(c.value)} per $1`,
  new_capital: c => c.no_ratio ? cap(c.unit.replace(' on ', ', ')) : `${num(c.value)}%`,
  dilution: c => `${num(c.value)}% a year`,
  buybacks: c => { const n = /^of \d+/.exec(c.unit ?? '')?.[0]; return `${c.value} ${n ? `${n} years` : ''}`; },
  write_offs: c => `${num(c.value)}%`,
  cash_backing: c => `${num(c.value)}×`,
};
function checkRow(id, name, c) {
  const average = c.average_percent == null ? '' : p(`Averaged ${CHECK_VALUE.roic(c)} a year ${c.average_years === 1 ? `in fiscal ${year(c.average_to)}` : `over ${c.average_years} years, fiscal ${year(c.average_from)} to ${year(c.average_to)}`}${c.available ? `. ${c.value} ${esc(c.unit)}` : ''}.`);
  const margin = c.trend_points_per_year == null ? '' : p(`Wobbled ${c.value} points around its trend, which ${c.trend_points_per_year < 0 ? 'fell' : 'rose'} ${Math.abs(c.trend_points_per_year)} points a year. Lowest to highest: ${c.range_points} points.`);
  const inputs = c.available ? origin({...c, value: 0, source: undefined}, {when: false}) : '';
  const shown = c.available || (id === 'roic' && c.average_percent != null) ? CHECK_VALUE[id](c) : '';
  return row(name, shown || '<span class="na">n/a</span>', `${c.available ? '' : p(stop(`Can’t be decided. ${plain(c.reason)}`))}${average}${margin}${c.note ? p(stop(upper(plain(c.note))), 'lines') : ''}${c.rule ? p(`Passes when: ${stop(esc(c.rule.charAt(0).toLowerCase() + c.rule.slice(1)))}`) : ''}${inputs}`,
    {badge: c.available && !c.pass ? c.failure ?? 'Fails' : ''});
}
const durabilityPart = d => rows(checkRow('roic', 'Returns on capital', d.checks.roic), checkRow('margins', 'Gross margin', d.checks.margins), checkRow('debt', 'Debt', d.checks.debt));
// Management checks (MGMT-1) are shown only; they do not change the fair value or the return.
function managementPart(m) {
  const c = m.checks;
  return `${p(`Not part of the fair value.${m.window ? ` Fiscal ${year(m.window.start)} to ${year(m.window.end)}.` : ''}`, 'cap')}${rows(
    checkRow('value_kept', 'Value from profit kept', c.value_kept), checkRow('new_capital', 'Return on new capital', c.new_capital), checkRow('dilution', 'Share count', c.dilution),
    checkRow('buybacks', 'Buyback prices', c.buybacks), checkRow('write_offs', 'Write-offs', c.write_offs), checkRow('cash_backing', 'Earnings backed by cash', c.cash_backing))}
    ${m.splits?.length || m.ignored_adjustments?.length ? p([m.splits?.length ? `Share counts are adjusted for splits: ${m.splits.map(s => `${day(s.date)}, ${s.factor} for 1`).join('; ')}.` : '', m.ignored_adjustments?.length ? `Price adjustments that are not whole splits, such as spin-offs, are left out: ${m.ignored_adjustments.map(s => `${day(s.date)}, ${s.factor}`).join('; ')}.` : ''].filter(Boolean).join(' '), 'cap') : ''}`;
}

// Finance companies (FIN-1): no return offered; book value, return on equity and price to book instead.
function financePart(f) {
  const roe = new Map((f.roe_average.series ?? []).map(r => [r.end, r])), book = new Map((f.book_value_growth.series ?? []).map(b => [b.end, b]));
  const ends = [...new Set([...book.keys(), ...roe.keys()])].sort().reverse();
  const g = f.book_value_growth, a = f.roe_average;
  return `${rows(
    factRow('Book value per share', f.book_value_per_share, 'What shareholders own per share, from the latest balance sheet, less preferred stock.'),
    factRow('Book value growth', g, g.available ? `Per share, a year, fiscal ${year(g.period.start)} to ${year(g.period.end)}.` : ''),
    factRow('Price to book', f.price_to_book, 'Market value over common equity.'),
    factRow('Return on equity', f.roe_ttm, 'Net income over the last 12 months, over the latest common equity.'),
    factRow('Average return on equity', a, a.available ? `Over ${a.years} fiscal years, ${year(a.from)} to ${year(a.to)}.` : ''))}
    ${ends.length ? `<h3>By fiscal year</h3><table class="t"><thead><tr><th scope="col">Fiscal year</th><th scope="col">Book value per share</th><th scope="col">Return on equity</th></tr></thead><tbody>
      ${ends.map(e => `<tr><th scope="row">${year(e)}</th><td>${val(book.get(e))}</td><td>${val(roe.get(e))}</td></tr>`).join('')}</tbody></table>` : ''}
    ${p(esc(f.gains_note), 'cap')}`;
}

// ---------- company: financials (P1-3, trend rule TR-2) ----------
const METRIC_NAME = {eps_diluted: 'Earnings per share', capex_to_revenue: 'Capital spending, share of revenue', debt_to_equity: 'Debt to equity'};
const metricName = m => METRIC_NAME[m.id] ?? esc(m.name);
const metricUnit = m => (has(m.latest) ? m.latest : (m.annual ?? m.series).find(has))?.unit;
// Row charts show the last 5 fiscal years (Joshua, 2026-12-14); quarters are in the metric's details.
function metricRow(m) {
  const recent = (m.annual ?? (m.fiscal_years ?? m.series).slice(m.fiscal_years ? -5 : 0)).map(f => has(f) ? f.value : undefined), unit = metricUnit(m);
  lazy.set(`m-${m.id}`, box => metricBody(box, m, 'annual'));
  return row(metricName(m), val(m.latest), '', {cls: 'm', lazy: `m-${m.id}`,
    mid: `<span class="c">${change(m.change)}<span class="onphone"> in a year</span></span><span class="sp">${sparkline(recent, {label: `${m.name}, ${m.annual || m.fiscal_years ? 'last 5 fiscal years' : 'last 20 quarters'}`, format: v => short(v, unit)})}</span>`});
}
function metricBody(box, m, mode) {
  const annualOnly = !m.series, yearly = annualOnly || mode === 'annual', list = annualOnly ? m.annual : yearly ? m.fiscal_years ?? [] : m.series, unit = (list.find(has) ?? {}).unit;
  const points = list.filter(has).map(f => [f.period.end, f.value]), keep = annualOnly ? list.length : yearly ? 5 : 8, older = list.slice(0, -keep);
  const long = m.cagr5 ? ['Growth over 5 years', m.cagr5] : m.change5 ? ['Change over 5 years', m.change5] : m.average ? ['5-year average', m.average] : undefined;
  const head = has(m.latest) ? `${period(m.latest.period)}.${long && has(long[1]) ? ` ${long[0]}: ${fmt(long[1])}${m.average?.available ? `, from ${fmt({...m.average, value: m.average.min})} to ${fmt({...m.average, value: m.average.max})}` : ''}.` : ''}${m.trend?.available ? ` Trend: ${esc(m.trend.label.toLowerCase())}. ${stop(esc(m.trend.explain ?? ''))}` : ''}` : stop(plain(m.latest?.reason ?? 'Not available'));
  const lines = fs => [...fs].reverse().map(f => `<tr><th scope="row">${f.period.type === 'FY' ? `Fiscal ${year(f.period.end)}` : f.period.type === 'Q' ? `To ${day(f.period.end)}` : period(f.period)}</th><td>${val(f)}</td><td class="from">${has(f) ? filings(f) : plain(f.reason ?? '')}</td></tr>`).join('');
  const table = fs => `<table class="t figures"><thead><tr><th scope="col">${yearly ? 'Year' : 'Quarter'}</th><th scope="col">Figure</th><th scope="col">Source</th></tr></thead><tbody>${lines(fs)}</tbody></table>`;
  box.innerHTML = `${p(head)}${annualOnly ? '' : `<div class="tabs mode" role="group" aria-label="Annual or quarterly">${['annual', 'quarterly'].map(k => `<button type="button" data-mode="${k}" aria-pressed="${k === mode}">${cap(k)}</button>`).join('')}</div>`}
    ${points.length < 2 ? '' : lineChart({label: `${m.name}, ${yearly ? 'by fiscal year' : 'by quarter'}`, series: [{name: m.name, points, gapDays: yearly ? 400 : 100}],
      ...(yearly && !annualOnly && points.length > 5 ? {ranges: [{id: '5y', label: '5Y', years: 5}, {id: 'all', label: 'All'}], range: '5y'} : {}), format: v => short(v, unit)})}
    ${table(list.slice(-keep))}${older.length ? more(`${older.length} older ${yearly ? 'years' : 'quarters'}`, table(older)) : ''}
    ${has(m.latest) && m.latest.calculation ? `<h4>How the latest figure is worked out</h4>${origin(m.latest, {when: false})}` : ''}`;
  const tabs = box.querySelector('.mode');
  if (tabs) tabs.onclick = e => { const b = e.target.closest('button'); if (b) metricBody(box, m, b.dataset.mode); };
}
function analystRow(a) {
  if (!a?.available) return row('Analyst ratings', '<span class="na">n/a</span>', p(stop(plain(a?.reason ?? 'Not available'))));
  return row('Analyst ratings', `${a.buy} of ${a.total} say buy`, `${p(`${a.hold} say hold and ${a.sell} say sell.`)}${p(esc(a.note))}${p(`${sourceText(a.source)}.`)}`);
}
function financialsPart(p1) {
  const basic = p1.metrics.filter(m => m.tier === 'basic'), rest = p1.metrics.filter(m => m.tier !== 'basic');
  return `<div class="mhead" aria-hidden="true"><span>Latest</span><span>Change in a year</span><span>Five fiscal years</span></div>
    ${rows(basic.map(metricRow))}${rest.length ? more(`${rest.length} more figures`, rows(rest.map(metricRow))) : ''}${rows(analystRow(p1.analyst))}`;
}
function financialsLine(p1) {
  const f = p1.metrics.find(m => m.id === 'revenue')?.change;
  return !has(f) ? 'From its filings' : f.absolute ? `Revenue ${change(f)} in a year` : f.value === 0 ? 'Revenue flat in a year' : `Revenue ${f.value > 0 ? 'up' : 'down'} ${Math.abs(f.value).toFixed(1)}% in a year`;
}

// ---------- company: what it does (DESC-1 the 10-K's own words, AI-2 Claude's summary) ----------
function aboutPart(d) {
  const i = d.item1, src = i?.source;
  const filed = src ? `${link(src.url, `${esc(src.form)} filed ${day(src.filed)}`)}` : 'its 10-K';
  // Open with enough of the description to read as an answer; the rest of the quote is one tap away.
  let n = 0, words = 0; const paras = i?.available ? i.paragraphs : [];
  while (n < paras.length && words < 40) words += paras[n++].split(/\s+/).length;
  const quote = i?.available
    ? `<div class="read">${paras.slice(0, n).map(t => p(esc(t))).join('')}${p(`The company’s own words, from ${filed}.`, 'cap')}</div>${paras.length > n ? more('More from the 10-K', `<div class="read">${paras.slice(n).map(t => p(esc(t))).join('')}${i.complete ? '' : p(`The first ${esc(i.words_quoted)} of ${esc(i.words_in_item)} words. The rest is in ${filed}.`, 'cap')}</div>`) : ''}`
    : p(stop(`No description: ${plain(i?.reason ?? 'not available')}`));
  return `${quote}${aiPart(d.ai_summary)}`;
}
function aiPart(a) {
  if (!a) return '';
  const title = '<h3>Claude’s summary of the 10-K</h3>';
  if (!a.available) return `${title}${p(stop(plain(a.reason)))}`;
  const passage = new Map(a.passages.map(q => [q.id, q]));
  const where = q => !q ? '10-K' : q.removed ? 'Last year’s 10-K, no longer in the latest' : `10-K, ${q.section === '1A' ? 'Risk Factors' : 'Business'}${q.new ? ', new this year' : ''}`;
  const item = x => row(esc(x.text), '', x.cites.map(c => `<blockquote>“${esc(c.quote)}”<small>${where(passage.get(c.id))}</small></blockquote>`).join(''), {cls: 'text'});
  const dated = s => link(s.url, `${esc(s.form)} filed ${day(s.filed)}`);
  return `${title}${a.fields.map(f => `<h4>${esc(f.title)}</h4>${f.items.length ? rows(f.items.map(item)) : p(esc(f.note), 'cap')}`).join('')}
    ${p(`Written by AI${a.source ? ` from the ${dated(a.source)}` : ''}${a.prior_source ? `, compared with the ${dated(a.prior_source)}` : ''}. Each quote is checked word for word; the summary is not checked by a person.${a.removed.length ? ` ${a.removed.length} ${a.removed.length === 1 ? 'point' : 'points'} left out: ${a.removed.map(r => plain(r.reason)).join('; ')}.` : ''}`, 'cap')}`;
}

// ---------- company: sources and data checks ----------
// The newest 10-K or 10-Q behind any statement line.
function latestFiling(lines) {
  let best;
  for (const l of Object.values(lines)) for (const f of l.series ?? []) {
    const s = f.source; if (s?.filed && /^10-[KQ]/.test(s.form ?? '') && (!best || s.filed > best.filed)) best = s;
  }
  return best;
}
// A data check in words: the balance sheet adds up, or a filed line stopped being updated.
const checkText = k => `${k.id.startsWith('fresh:') ? '' : `${plain(k.id.replace(/^identity:/, 'balance sheet, ').replace(/\s*([=+])\s*/g, ' $1 '))}${k.date ? `, ${day(k.date)}` : ''}: `}${plain(k.detail).replace(/\b\d{5,}\b/g, n => Number(n).toLocaleString('en-US'))}${k.warning ? ` (${plain(k.warning)})` : ''}`;
const flagText = f => `${day(f.date)}: ${plain(f.detail)}`;
// What deserves a look now. Large price moves over a year old are kept in a row of their own.
function dataIssues(c) {
  const h = c.health, yearAgo = new Date(Date.parse(c.price.date ?? c.as_of.date) - 366 * 864e5).toISOString().slice(0, 10);
  return {now: [...c.statements.checks.filter(k => !k.ok).map(k => upper(checkText(k))),
    ...(h.prices_stale ? [`${c.price.date ? `Prices stop at ${day(c.price.date)}` : 'No prices'}. The price source refused newer ones: ${plain(h.prices_stale)}`] : []), ...(h.price_rejected ? [`${h.price_rejected} price ${h.price_rejected === 1 ? 'row' : 'rows'} rejected`] : []), ...h.price_flags.filter(f => f.date >= yearAgo).map(f => `Price on ${flagText(f)}`)],
  old: h.price_flags.filter(f => f.date < yearAgo)};
}
function sourcesPart(c, {now, old}) {
  const f = latestFiling(c.statements.lines), s = c.sector, d = c.part2, passed = c.statements.checks.filter(k => k.ok);
  const site = d?.website && (/^https?:/.test(d.website) ? d.website : `https://${d.website}`);
  const methods = [c.valuation?.pe_ttm?.calculation?.method, c.part1?.method, c.part1?.trend_rule?.version, c.part2?.method, c.part2?.ai_summary?.method, c.part3?.own_pe?.method, c.part3?.market?.method, c.part3?.checks?.method, c.part3?.management?.method, c.part3?.finance?.method, c.chart_method?.id].filter(Boolean);
  return `${facts([
    f && ['Latest filing', link(f.url, `${esc(f.form)}, ${day(f.filed)}`)],
    ['All SEC filings', link(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(c.cik)}`, `CIK ${esc(c.cik)}`)],
    ['Sector', s?.id ? `<a href="#/sector/${esc(s.id)}">${esc(s.name)}</a><small>${esc(s.basis)}</small>` : plain(s?.reason ?? 'n/a')],
    c.profile.sic_description && ['SEC industry', esc(c.profile.sic_description)],
    d?.address && ['Headquarters', esc(d.address)], d?.phone && ['Phone', esc(d.phone)], site && ['Website', link(site, esc(d.website))]])}
    ${now.length ? `<h3>Needs a look</h3>${bullets(now)}` : ''}
    ${rows(row('Checks that passed', String(passed.length), bullets(passed.map(k => upper(checkText(k))))),
      old.length ? row('Older price jumps', String(old.length), `${p('Large one-day moves in the price data, kept as they are.')}${bullets(old.map(flagText))}`) : '',
      c.health.unavailable.length ? row('Figures not available', String(c.health.unavailable.length), bullets(c.health.unavailable.map(u => upper(plain(u))))) : '',
      row('Calculation methods', '', `${p(`Versions: ${[...new Set(methods)].map(esc).join(', ')}.`)}${c.part1?.trend_rule ? p(`Trends: ${esc(c.part1.trend_rule.text)}`) : ''}${p('Fourth quarters are the full year minus the first nine months.')}`))}`;
}

// ---------- pages ----------
// The one loading shape, the same as the company page it turns into.
const skeleton = () => `<div class="skeleton" aria-busy="true" aria-label="Loading"><i class="s-name"></i><i class="s-verdict"></i><i class="s-why"></i><i class="s-scale"></i>${'<i class="s-row"></i>'.repeat(6)}</div>`;

const priceOf = c => has({...c.price, value: c.price?.close}) ? {...c.price, value: c.price.close, unit: 'USD/shares'} : c.price ?? {available: false};
// A list where each row is a link. Columns after the first two are hidden on phones.
function companyList(list, groups) {
  // One date for the list; a company whose price is older says so on its own row.
  const latest = list.map(c => c.price?.date).filter(Boolean).sort().at(-1);
  return `${latest ? p(`Closing prices from ${day(latest)}.`, 'cap') : ''}<div class="list companies"><div class="lhead" aria-hidden="true"><span></span><span>Price</span><span>1-year return</span><span>Market value</span><span>Price to earnings</span></div>${(groups ?? [{list}]).map(g => `${g.name ? `<h3>${esc(g.name)}</h3>` : ''}${[...g.list].sort(byName).map(c => c.available === false
    ? `<div class="lrow gone"><span class="n">${esc(c.ticker)}<small>${plain(c.reason)}</small></span></div>`
    : `<a class="lrow" href="#/company/${esc(c.ticker)}"><span class="n">${esc(tidy(c.name, c.ticker))}<small>${esc(c.ticker)}${c.price?.date && c.price.date !== latest ? `, ${day(c.price.date)}` : ''}</small></span><span class="v">${val(priceOf(c))}</span><span class="c">${has(c.return_1y) ? `${signed(c.return_1y.value, 1)}%<span class="onphone"> in a year</span>` : val(c.return_1y)}</span><span class="x">${val(c.market_cap)}</span><span class="x">${val(c.pe_ttm)}</span>${CHEVRON}</a>`).join('')}`).join('')}</div>`;
}
const savedOrder = () => { try { return localStorage.getItem('order'); } catch { return null; } };
async function home() {
  const ix = await get('data/index.json'), sp = ix.sp500, pe = new Map((sp?.available ? sp.sectors : []).map(s => [s.id, s]));
  const sectors = [...ix.sectors].sort(bySector).map(s => `<a class="lrow" href="#/sector/${esc(s.id)}"><span class="n">${esc(s.name)}</span><span class="v">${pe.size ? val({...pe.get(s.id), unit: 'ratio'}) : ''}</span>${CHEVRON}</a>`).join('');
  const excluded = sp?.available && sp.excluded.length ? row('Companies left out', String(sp.excluded.length), `${p(`${sp.excluded.reduce((a, x) => a + x.weight, 0).toFixed(2)}% of the index by weight.`)}${bullets(sp.excluded.map(x => `${esc(x.ticker)}, ${esc(x.weight)}%: ${plain(x.reason)}`))}`) : '';
  const groups = sectorGroups(ix.sectors, ix.companies), az = savedOrder() === 'az';
  app.innerHTML = `<div class="listhead"><h1>Companies</h1><div class="tabs" id="order" role="group" aria-label="Order"><button type="button" aria-pressed="${!az}">By sector</button><button type="button" aria-pressed="${az}">A to Z</button></div></div><div id="cos">${companyList(ix.companies, az ? undefined : groups)}</div>
    <h2>Sectors</h2>${sp?.available ? `${p('Price to earnings of S&amp;P 500 members.', 'cap')}${rows(row('S&amp;P 500', val(sp.index), `${p(coverage(sp.index))}${p(`Worked out as: ${plain(sp.formula)}.`)}${p(`SPY holdings of ${day(sp.holdings_as_of)}, Finnhub prices of ${day(sp.price_date)}, earnings from SEC filings.`)}`), excluded)}` : sp ? p(stop(`No price to earnings: ${plain(sp.reason)}`), 'cap') : ''}
    <div class="list">${sectors}</div>`;
  const tabs = [...document.querySelectorAll('#order button')];
  tabs.forEach((b, i) => b.onclick = () => {
    try { localStorage.setItem('order', i ? 'az' : 'sector'); } catch { /* storage blocked: the choice lasts until the page is left */ }
    tabs.forEach(x => x.setAttribute('aria-pressed', x === b));
    document.getElementById('cos').innerHTML = companyList(ix.companies, i ? undefined : groups);
  });
}

async function company(t) {
  let c;
  try { c = await get(`data/companies/${encodeURIComponent(t)}.json`); }
  catch (e) { if (e.status === 404) return lookupStart(t); throw e; }
  lazy.clear();
  const v = c.valuation, p3 = c.part3, k = p3?.checks, f = p3?.finance, m = p3?.management, year1 = c.returns['1y'], b = c.backdrop, gdp = k?.macro?.nominal_gdp_now;
  const pe = p3?.own_pe?.available ? p3.own_pe.current : v.pe_ttm, issues = dataIssues(c), n = issues.now.length;
  app.innerHTML = `<div class="title"><h1>${esc(tidy(c.name, c.ticker))} <span>${esc(c.ticker)}</span></h1>${c.price.available ? `<p class="price">${usd(c.price.close)}</p><p class="cap">Close on ${day(c.price.date)}</p>` : `<p class="cap">${stop(`No price: ${plain(c.price.reason)}`)}</p>`}</div>
    ${answer(p3, c.ticker)}
    <div class="secs">
    ${section('Price', has(year1) ? `${year1.value < 0 ? 'Down' : 'Up'} ${Math.abs(year1.value).toFixed(1)}% in a year` : 'Not a full year of prices', pricePart(c), {open: true})}
    ${f ? section('Book value and returns', has(f.roe_average) ? `Earned ${fmt(f.roe_average)} a year on equity` : 'From its filings', financePart(f)) : ''}
    ${section('Fair value', has(k?.worth) ? `How we get to about ${about(k.worth.value)} a share` : has(pe) ? `${fmt(pe)} earnings` : 'Can’t be estimated', `${k ? fairRows(k) : ''}${pePart(p3, v)}${otherMeasures(v)}`)}
    ${k ? section('Lasting business', tally(k.durability.checks), durabilityPart(k.durability)) : ''}
    ${m ? section('Management', tally(m.checks), managementPart(m)) : ''}
    ${c.part1 ? section('Financials', financialsLine(c.part1), financialsPart(c.part1)) : ''}
    ${c.part2 ? section('What it does', esc(c.part2.sic_description ?? c.profile.sic_description ?? ''), aboutPart(c.part2)) : ''}
    ${section('Economy', economyLine(b), economy(b, has(gdp) ? p(`Nominal GDP grew ${gdp.value.toFixed(1)}% over the four quarters to ${esc(gdp.period.end)}. The fair value doesn’t use it.`) : ''))}
    ${section('Sources and data checks', n ? `${n} ${n === 1 ? 'thing needs' : 'things need'} a look` : 'No problems found', sourcesPart(c, issues))}</div>`;
}

async function sector(id) {
  const s = await get(`data/sectors/${encodeURIComponent(id)}.json`);
  const r = s.rollups, sp = s.sp500;
  const used = f => has(f) ? `From ${f.members_used} of ${f.members_total} companies.` : '';
  const roll = (name, f) => factRow(name, f, used(f));
  app.innerHTML = `<h1>${esc(s.name)}</h1>${s.detail ? p(esc(s.detail), 'cap') : ''}
    <h2>Companies</h2>${s.companies.length ? companyList(s.companies) : p('None yet. Look one up to add it.')}
    <h2>Averages</h2>${rows(
      sp?.available ? factRow('Price to earnings, S&amp;P 500 members', sp, coverage(sp)) : row('Price to earnings, S&amp;P 500 members', '<span class="na">n/a</span>', p(stop(plain(sp?.reason ?? 'Not in this build')))),
      ...(r.available === false ? [] : [roll('Price to earnings, all together', r.pe_aggregate), roll('Price to earnings, median', r.pe_median), roll('Enterprise value to sales, median', r.ev_sales_median), roll('Operating margin, median', r.operating_margin_median),
        roll('Revenue growth, median', r.revenue_growth_median), roll('Debt to equity, median', r.debt_to_equity_median), roll('1-year return, median', r.return_1y_median)]))}
    ${r.available === false ? p(stop(plain(r.reason)), 'cap') : ''}
    <h2>Economy</h2>${economy(s.macro)}
    ${rows(row('How companies are sorted into sectors', '', `${p(`By the SEC industry code each company files under, using the ${link(s.classification.url, 'Fama-French 12 industries')} (group ${esc(s.ff)}, ${esc(s.code)}).`)}${p(`Codes in this group: ${s.sic_ranges.length ? esc(s.sic_ranges.map(q => q.map(n => String(n).padStart(4, '0')).join('-')).join(', ')) : 'every code outside groups 1 to 11'}.`)}`))}`;
}

// ---------- lookup ----------
let tickerList;
async function tickers() { tickerList ??= await get('data/tickers.json').catch(() => []); return tickerList; }
const q = document.getElementById('q'), dl = document.getElementById('tickers');
q.addEventListener('input', async e => {
  const s = q.value.trim().toUpperCase(); if (s.length < 1) return;
  const hits = (await tickers()).filter(([t, n]) => t.startsWith(s) || n.toUpperCase().includes(s)).slice(0, 12);
  dl.innerHTML = hits.map(([t, n]) => `<option value="${esc(t)}">${esc(n)}</option>`).join('');
  // Picking a suggestion opens it; browsers mark that as a replacement, or give no input type.
  if ((!e.inputType || e.inputType === 'insertReplacementText') && hits.some(([t]) => t === s)) document.getElementById('lookup').requestSubmit();
});
document.getElementById('lookup').addEventListener('submit', async e => {
  e.preventDefault();
  const s = q.value.trim().toUpperCase().replace(/[./]/g, '-'); if (!s) return;
  const list = await tickers();
  const hit = list.find(([t]) => t === s) ?? list.find(([, n]) => n.toUpperCase().includes(s));
  location.hash = `#/company/${encodeURIComponent(hit ? hit[0] : s)}`;
  q.value = ''; q.blur();
});

// The research runs on GitHub Actions (functions/api/lookup.js starts it), so it carries on when
// this page is closed or the phone locks. The page only watches: it asks where the run stands,
// checks again as soon as the page is visible, and offers Try again when a run fails.
let watching;   // the newest lookup watcher; starting another stops the older one
async function lookupStart(t, {retry = false} = {}) {
  const list = await tickers();
  const known = list.find(([x]) => x === t);
  if (list.length && !known) {
    const near = list.filter(([x, n]) => x.startsWith(t) || x.startsWith(t.slice(0, -1)) && x.length === t.length).slice(0, 6);
    app.innerHTML = `<h1>${esc(t)}</h1><p>No SEC-registered company has the ticker ${esc(t)}, so there is nothing to research. Check the spelling, or type the company name in the box above.</p>
      ${near.length ? `<p>Close matches: ${near.map(([x, n]) => `<a href="#/company/${esc(x)}">${esc(x)}</a> ${esc(n)}`).join(', ')}</p>` : ''}`;
    return;
  }
  app.innerHTML = `<h1>${esc(tidy(known?.[1] ?? t, t))} <span>${esc(t)}</span></h1>
    <p>Not researched yet. Gathering filings and prices on the server now; this takes about a minute. You can close this page or lock your phone: the research keeps going, and the company is here when you come back.</p>
    <p class="cap" id="lk">Starting…</p><p id="lk-act"></p>`;
  const me = {}, here = () => watching === me && location.hash.endsWith(`/${encodeURIComponent(t)}`);
  const status = (m, {again = false, run} = {}) => {
    if (!here()) return;
    document.getElementById('lk').innerHTML = `${esc(m)}${run ? ` <a href="${esc(run)}" target="_blank" rel="noopener">Run log</a>` : ''}`;
    const act = document.getElementById('lk-act');
    act.innerHTML = again ? '<button type="button" class="btn">Try again</button>' : '';
    if (again) act.querySelector('button').onclick = () => lookupStart(t, {retry: true});
  };
  watching = me;
  // Ask the server whether a lookup is already on its way (opened from another tab, or before the
  // phone locked); start one only if not, or when Try again was pressed.
  let since;
  const ask = () => fetch(`api/lookup?ticker=${encodeURIComponent(t)}${since ? `&since=${since}` : ''}`, {cache: 'no-store'}).then(async r => ({ok: r.ok, ...(await r.json().catch(() => ({error: `answered ${r.status}`})))}));
  try {
    const s = retry ? {state: 'none'} : await ask();
    if (s.state === 'queued' || s.state === 'running') since = Date.parse(s.created_at);
    else {
      const r = await fetch('api/lookup', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ticker: t})});
      const body = await r.json().catch(() => ({}));
      if (!r.ok) return status(`Could not start the research: ${body.error ?? r.status}.`, {again: true});
      since = body.since ?? Date.now();
    }
  } catch (e) { return status(`Could not reach the lookup service (${e.message}).`, {again: true}); }

  let timer, busy = false;
  const check = async () => {
    clearTimeout(timer);
    if (!here() || busy) return;
    busy = true;
    try {
      const s = await ask();
      if (!here()) return;
      const min = Math.max(0, Math.round((Date.now() - since) / 60000)), took = min ? `${min} min so far` : 'under a minute so far';
      if (!s.ok) return status(`Could not check on the research: ${s.error}.`, {again: true});
      if (s.state === 'done') return finished(s.url);
      // A lookup publishes the numbers before the AI summary; show the company as soon as it is up.
      if (s.state === 'running' && await get(`data/companies/${encodeURIComponent(t)}.json`).then(() => true, () => false)) return here() && route();
      if (s.state === 'failed') return status(`The research run ${s.conclusion === 'cancelled' ? 'was cancelled' : 'failed'}.`, {again: true, run: s.url});
      if (s.state === 'starting' && Date.now() - since > 3 * 60e3) return status('The research run never started on GitHub.', {again: true});
      status(s.state === 'queued' ? `Waiting for ${s.waiting_for ?? 'another build'} to finish first… ${took}.` : s.state === 'running' ? `Building… ${took}.` : 'Starting…', {run: s.url});
      timer = setTimeout(check, 10000);
    } catch (e) { status(`Could not check on the research (${e.message}).`, {again: true}); }
    finally { busy = false; }
  };
  // The run finished and published the site: show the company, or say why it is not there.
  const finished = async run => {
    try { await get(`data/companies/${encodeURIComponent(t)}.json`); return route(); }
    catch (e) { if (e.status !== 404) return status(`The research finished, but the page could not load (${e.message}).`, {again: true, run}); }
    const ix = await get('data/index.json').catch(() => null);
    const why = ix?.companies?.find(c => c.ticker === t && c.available === false)?.reason ?? (ix?.lookup_failed?.query === t ? ix.lookup_failed.reason : undefined);
    status(why ? `The research finished, but ${t} could not be built: ${why}.` : `The research finished, but SEC has no company with the ticker ${t}.`, {again: true, run});
  };
  // Timers pause while the phone is locked; check at once when the page is shown again.
  const onShow = () => { if (!here()) return document.removeEventListener('visibilitychange', onShow); if (!document.hidden) check(); };
  document.addEventListener('visibilitychange', onShow);
  timer = setTimeout(check, 5000);
}

// ---------- router ----------
async function route() {
  const [, kind, id] = location.hash.split('/').map(decodeURIComponent);
  try {
    if (kind === 'company' && id) { app.innerHTML = skeleton(); await company(id.toUpperCase()); }
    else if (kind === 'sector' && id) await sector(id);
    else await home();
  } catch (e) {
    app.innerHTML = `<p>Could not load this page (${esc(e.message)}).</p><p><button type="button" class="btn" id="reload">Try again</button></p>`;
    document.getElementById('reload').onclick = route;
  }
  window.scrollTo(0, 0);
  backBtn.hidden = !standalone || !location.hash || location.hash === '#/';
}
window.addEventListener('hashchange', route);
// Opened from the Home Screen there is no browser back button or pull-to-refresh: show a Back
// button on inner pages, and reload on return after an hour away so the daily data is fresh.
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const backBtn = document.getElementById('back');
backBtn.onclick = () => history.length > 1 ? history.back() : (location.hash = '#/');
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (standalone && hiddenAt && Date.now() - hiddenAt > 3600e3) location.reload();
});
// "/" jumps to the search box, as on the dashboard.
document.addEventListener('keydown', e => { if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) { e.preventDefault(); q.focus(); } });
get('data/index.json').then(ix => { renderStrip(ix.backdrop); document.getElementById('build').textContent = `Updated ${day(ix.generated_at)}, with data up to ${day(ix.as_of.cutoff)}.`; }).catch(() => {});
route();
