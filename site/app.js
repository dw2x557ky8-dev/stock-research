// Research site: renders the JSON written by scripts/run.mjs. Routes: #/, #/company/TICKER, #/sector/ID.
// Every number can be opened to show where it came from (its source, formula and inputs).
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
const facts = new Map(); let factId = 0;

// ---------- number formatting ----------
function money(v) {
  if (v < 0) return `-${money(-v)}`;
  const a = Math.abs(v);
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${v.toLocaleString('en-US', {maximumFractionDigits: 2})}`;
}
function fmt(f) {
  const v = f.value;
  switch (f.unit) {
    case 'USD': return money(v);
    case 'USD/shares': return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
    case 'shares': return v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toLocaleString('en-US');
    case 'ratio': return `${v.toFixed(1)}×`;
    case 'percent': return `${v.toFixed(1)}%`;
    case 'percent a year': return `${v.toFixed(1)}%/yr`;
    case 'percentage points': return `${v >= 0 ? '+' : ''}${v.toFixed(2)} pts`;
    default: return typeof v === 'number' ? v.toLocaleString('en-US', {maximumFractionDigits: 2}) : esc(v);
  }
}
// Short axis labels: $416B, 45%, 1.2×.
function short(v, unit) {
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  if (unit === 'USD') return a >= 1e12 ? `${sign}$${(a / 1e12).toFixed(1)}T` : a >= 1e9 ? `${sign}$${(a / 1e9).toFixed(a >= 1e11 ? 0 : 1)}B` : a >= 1e6 ? `${sign}$${(a / 1e6).toFixed(0)}M` : `${sign}$${a.toFixed(0)}`;
  if (unit === 'USD/shares') return `${sign}$${a.toFixed(2)}`;
  if (unit === 'ratio') return `${v.toFixed(1)}×`;
  if (/^percent/.test(unit ?? '')) return `${v.toFixed(a >= 10 ? 0 : 1)}%`;
  if (unit === 'shares') return a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : `${(a / 1e6).toFixed(0)}M`;
  return v.toLocaleString('en-US', {maximumFractionDigits: 1});
}
// A fact as clickable text, or "n/a" with its reason. Never a bare blank.
function val(f, text) {
  if (!f || f.available === false || typeof f.value !== 'number') return `<span class="na" title="${esc(f?.reason ?? 'Not available')}">${f?.loss ? 'Loss' : 'n/a'}</span>`;
  const id = ++factId; facts.set(id, f);
  return `<span class="src" data-fact="${id}" title="Where this number came from">${text ?? fmt(f)}</span>`;
}
const reasonLine = f => f && f.available === false ? `<div class="small muted">${esc(f.reason)}</div>` : '';
const tone = (t, label) => `<span class="tone ${esc(t ?? 'neutral')}">${esc(label)}</span>`;
const ARROW = {up: '▲', down: '▼', flat: '▶'};
const arrow = move => ARROW[move] ? `<span class="arrow" aria-label="${esc(move)}">${ARROW[move]}</span>` : '';

// ---------- source dialog ----------
const dialog = document.createElement('dialog');
document.body.append(dialog);
function describeSource(s) {
  if (!s) return '';
  if (s.publisher === 'SEC') return `SEC ${esc(s.form ?? s.kind)} ${s.accession ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.accession)}</a>` : ''}, filed ${esc(s.filed ?? '')}${s.concept ? `, concept <code>${esc(s.concept)}</code>` : ''}`;
  if (s.publisher === 'Tiingo') return `Tiingo end-of-day price for ${esc(s.date)}`;
  if (s.publisher === 'macro-dashboard') return `Macro dashboard snapshot, series <code>${esc(s.series)}</code>${s.observation_id ? ` (observation ${esc(s.observation_id)})` : ''}`;
  return esc(JSON.stringify(s));
}
// Footnotes under sections and charts show one line until tapped.
document.addEventListener('click', e => {
  const f = e.target.closest('.foot');
  if (f && !e.target.closest('a, [data-fact], button')) f.classList.toggle('open');
});
document.addEventListener('click', e => {
  const el = e.target.closest('[data-fact]');
  if (!el) return;
  const f = facts.get(Number(el.dataset.fact));
  const inputs = (f.inputs ?? []).map(i => i.publisher ? `<li>${describeSource(i)}</li>` : `<li>${esc(i.name ?? i.ticker ?? '')}${typeof i.value === 'number' ? ` = ${esc(i.value.toLocaleString('en-US'))}` : ''}${i.period?.end ? ` (${esc(i.period.start ? i.period.start + ' to ' : '')}${esc(i.period.end)})` : ''}${i.source ? `: ${describeSource(i.source)}` : ''}${i.calculation ? `: ${esc(i.calculation.formula)}` : ''}</li>`).join('');
  dialog.innerHTML = `<h3>${esc(fmt(f))}</h3>
    ${f.period ? `<p>Period: ${esc(f.period.start ? f.period.start + ' to ' : '')}${esc(f.period.end ?? '')} ${esc(f.period.type ?? '')}</p>` : ''}
    ${f.source ? `<p>Source: ${describeSource(f.source)}</p>` : ''}
    ${f.calculation ? `<p>Formula (${esc(f.calculation.method)}): <code>${esc(f.calculation.formula)}</code></p>` : ''}
    ${inputs ? `<p>Inputs:</p><ul>${inputs}</ul>` : ''}
    ${f.note ? `<p class="muted">${esc(f.note)}</p>` : ''}
    ${f.superseded ? `<p class="muted">Earlier filed values: ${f.superseded.map(x => `${esc(x.value.toLocaleString('en-US'))} (${esc(x.accession)}, ${esc(x.filed)})`).join('; ')}</p>` : ''}
    <details><summary>Raw record</summary><pre>${esc(JSON.stringify(f, null, 1))}</pre></details>
    <form method="dialog"><button class="link">Close</button></form>`;
  dialog.showModal();
});

// ---------- macro backdrop ----------
// Dashboard-style tiles: label, status in its tone, direction arrow. Copied from the snapshot as is.
const tile = (name, f, extra = '') => f.available
  ? `<div class="card ${esc(f.tone ?? '')}"><div class="label">${esc(name)}</div><div>${tone(f.tone, f.label)}${arrow(f.move)}</div>${extra}</div>`
  : `<div class="card"><div class="label">${esc(name)}</div><div class="muted small">${esc(f.reason)}</div></div>`;
function backdrop(b, {all = false} = {}) {
  if (!b?.available) return `<section class="panel"><h3>Macro links</h3><p class="muted">Not available: ${esc(b?.reason ?? 'no macro snapshot')}</p></section>`;
  const h = b.headlines, rr = h.recession_risk, ns = h.nominal_spending;
  const head = !all ? '' : `<div class="grid">${tile('Recession risk', rr, rr.available ? `<div class="small muted">${esc(rr.explain ?? '')}</div>` : '')}
    ${tile(`Nominal spending vs ${ns.target ?? 4.5}% target`, {...ns, move: ns.direction?.move}, ns.available ? `<div class="small muted">${esc(ns.value)}% (${ns.gap >= 0 ? '+' : ''}${esc(ns.gap)} pts, ${esc(ns.reference)})</div>` : '')}</div>`;
  const list = all ? b.strip.map(m => ({...m, why: ''})) : (b.modules ?? []).map(m => m.available ? {id: m.id, name: m.name, available: true, label: m.status.label, tone: m.status.tone, move: m.direction?.move, direction: m.direction?.label} : m);
  const mods = list.length ? `<h3 style="margin-top:${all ? 14 : 0}px">${all ? 'Where things stand' : `${esc(b.sector?.name ?? '')} links <span class="muted small" style="text-transform:none;letter-spacing:0;font-weight:400">(${esc(b.sector?.why ?? '')})</span>`}</h3>
    <div class="grid">${list.map(m => tile(m.name ?? m.id, m, m.available && m.direction ? `<div class="small muted">${esc(m.direction)}</div>` : '')).join('')}</div>` : '';
  const outlook = !all ? '' : `<h3 style="margin-top:14px">Outlook, 3 to 6 months</h3><div class="grid">${b.outlook.map(o => `<div class="card ${esc(o.tone)}${o.related || all ? '' : ' muted'}"><div class="label">${esc(o.question ?? o.cell)}</div>${tone(o.tone, o.verdict)}</div>`).join('')}</div>`;
  const stale = b.stale ? `<div class="warnbox">${esc(b.stale.reason)}</div>` : '';
  return `<section class="panel">${stale}${head}${mods}${outlook}
    <p class="foot">From the macro dashboard snapshot at ${esc(b.as_of.cutoff)} (${esc(b.as_of.window)}), id ${esc((b.provenance?.snapshot_id ?? '').slice(0, 12))}. Labels and colors are the dashboard's own.${all ? '' : ' Select the strip at the top for the full backdrop.'}</p></section>`;
}

// ---------- macro ticker strip (every page) ----------
const asOfText = iso => { const d = new Date(iso); if (isNaN(d)) return esc(iso);
  const o = {timeZone: 'America/New_York'};
  return `<span class="wide">${d.toLocaleString('en-US', {...o, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})} ET</span><span class="narrow">${d.toLocaleString('en-US', {...o, month: 'numeric', day: 'numeric'})}</span>`; };
function renderStrip(b) {
  const el = document.getElementById('strip'), open = document.getElementById('backdrop-open');
  if (!b?.available) { el.innerHTML = `<div class="asof">MACRO&gt; <span class="muted">unavailable: ${esc(b?.reason ?? 'no snapshot')}</span></div>`; return; }
  const items = b.strip.map(m => `<span class="item"><b>${esc(m.name)}</b>${m.available ? `<span class="${esc(m.tone ?? 'neutral')}">${esc(m.label)}</span>${arrow(m.move)}` : `<span class="muted">n/a</span>`}</span>`).join('');
  el.innerHTML = `<div class="asof">MACRO&gt; <span class="muted">${asOfText(b.as_of.cutoff)}${b.stale ? ' · stale' : ''}</span></div>
    <div class="view" role="button" tabindex="0" aria-expanded="false" aria-controls="backdrop-open" title="Show the full macro backdrop">
      <div class="track">${items}<span class="dup" aria-hidden="true" style="display:contents">${items}</span></div></div>`;
  el.querySelector('.track').style.setProperty('--strip-secs', `${Math.max(30, b.strip.length * 5)}s`);
  const view = el.querySelector('.view');
  const toggle = () => {
    const show = open.hidden; open.hidden = !show; view.setAttribute('aria-expanded', show); el.classList.toggle('paused', show);
    if (show) open.innerHTML = backdrop(b, {all: true});
  };
  view.onclick = toggle;
  view.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
}

// ---------- price chart (PX-1 data from the build) ----------
function priceChart(points, method) {
  const rows = points.map(p => [p[0], p[2]]), sma = points.filter(p => p.length > 3).map(p => [p[0], p[3]]);
  return lineChart({
    label: 'Adjusted close price and 200-day average',
    series: [{name: 'Adjusted close', points: rows}, {name: '200-day average', points: sma, dash: true, color: 'var(--series-2)'}],
    ranges: [{id: '1y', label: '1Y', years: 1}, {id: '5y', label: '5Y', years: 5}, {id: '10y', label: '10Y', years: 10}], range: '5y',
    format: v => `$${v.toFixed(v < 10 ? 2 : 0)}`,
    empty: 'No price history.',
    footnote: `Tiingo end-of-day adjusted close (splits and dividends) · ${esc(method?.id ?? 'PX-1')}: 200-day average = ${esc(method?.sma200_adj ?? '')} · ${esc(method?.sampling ?? '')}`,
  });
}

// ---------- pages ----------
async function home() {
  const ix = await get('data/index.json');
  const rows = ix.companies.map(c => c.available === false
    ? `<tr><td>${esc(c.ticker)}</td><td colspan="5" class="muted">${esc(c.reason)}</td></tr>`
    : `<tr><td><a href="#/company/${esc(c.ticker)}">${esc(c.ticker)}</a> <span class="muted">${esc(c.name)}</span></td><td class="sec">${c.sector?.id ? `<a href="#/sector/${esc(c.sector.id)}">${esc(c.sector.name)}</a>` : '<span class="muted">n/a</span>'}</td>
       <td data-label="Price">${val(c.price?.available ? {...c.price, value: c.price.close, unit: 'USD/shares'} : c.price)}</td><td data-label="Mkt cap">${val(c.market_cap)}</td><td data-label="P/E">${val(c.pe_ttm)}</td><td data-label="1y">${val(c.return_1y)}</td></tr>`).join('');
  app.innerHTML = `<p class="sub">Companies and sectors against the macro dashboard's latest snapshot. Select any number to see where it came from; select the strip at the top for the full macro backdrop.</p>
    <h2>Tracked companies</h2><div class="scroll"><table class="companies"><thead><tr><th>Company</th><th>Sector</th><th>Price</th><th>Market cap</th><th>P/E (TTM)</th><th>1-year return</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${sp500Table(ix.sp500)}
    <h2>Sectors</h2><div class="grid">${ix.sectors.map(s => `<a class="card" href="#/sector/${esc(s.id)}"><div class="label">FF${esc(s.ff)} ${esc(s.code)}</div><div style="font-weight:700">${esc(s.name)}</div><div class="small muted">${s.members.length ? esc(s.members.join(', ')) : 'No tracked companies yet'}</div></a>`).join('')}</div>`;
}

function sp500Table(sp) {
  if (!sp) return '';
  if (!sp.available) return `<h2>S&amp;P 500 P/E</h2><p class="muted">${esc(sp.reason)}</p>`;
  const row = (name, f, href) => `<tr><td>${href ? `<a href="${href}">${name}</a>` : name}</td><td>${val(f, times(f))}</td><td class="small muted">${f.coverage ? `${f.coverage.members}/${f.coverage.members_total} · ${Math.round(f.coverage.share_of_weight_pct)}%` : ''}</td></tr>`;
  const fact = x => x.available ? {...x, calculation: {formula: sp.formula, method: sp.method}, inputs: [{name: `SPY holdings ${sp.holdings_as_of}, prices ${sp.price_date}`, source: {publisher: 'S&P 500 batch (VAL-3)', file_sha256: sp.file_sha256}}]} : x;
  return `<h2>S&amp;P 500 P/E</h2><div class="scroll"><table><thead><tr><th>Group</th><th>P/E</th><th>Covered</th></tr></thead><tbody>
    ${row('<b>S&amp;P 500</b>', fact(sp.index))}${sp.sectors.map(x => row(`<span title="${esc(x.name)}">FF${esc(x.ff)} ${esc(x.code)}</span>`, fact(x), `#/sector/${esc(x.id)}`)).join('')}</tbody></table></div>
    <p class="foot">${esc(sp.method)}: ${esc(sp.formula)}. SPY holdings of ${esc(sp.holdings_as_of)}, Finnhub prices of ${esc(sp.price_date)}, SEC filings. Covered: members used and share of the group's weight. Hover a group for its full name.</p>
    ${sp.excluded.length ? `<details class="small"><summary>Left out: ${sp.excluded.length} members, ${esc(sp.excluded.reduce((a, x) => a + x.weight, 0).toFixed(2))}% of the weight</summary><ul>${sp.excluded.map(x => `<li>${esc(x.ticker)} (${esc(x.weight)}%): ${esc(x.reason)}</li>`).join('')}</ul></details>` : ''}`;
}

const card = (label, f, extra = '') => `<div class="card"><div class="label">${label}</div><div class="value">${val(f)}</div>${reasonLine(f)}${extra}</div>`;

// ---------- Part 1: financial metrics (P1-3, trend rule TR-2) ----------
const TIER_RANK = {basic: 0, advanced: 1, all: 2};
function changeText(f) {
  if (!f?.available) return val(f);
  const up = f.value > 0, down = f.value < 0;
  // P1-3: from a loss, the change is in the metric's own unit ($, $ per share, ×), not percent.
  const text = f.absolute ? `${f.value >= 0 ? '+' : ''}${fmt(f)}` : `${f.value >= 0 ? '+' : ''}${f.value.toFixed(f.unit === 'percentage points' ? 2 : 1)}${f.unit === 'percentage points' ? ' pts' : '%'}`;
  return `<span class="${up ? 'up' : down ? 'down' : ''}">${arrow(up ? 'up' : down ? 'down' : 'flat')} ${val(f, text)}</span>`;
}
function part1Rows(p, tier) {
  const shown = p.metrics.filter(m => TIER_RANK[m.tier] <= TIER_RANK[tier]);
  return Object.entries(p.groups).map(([g, gname]) => {
    const ms = shown.filter(m => m.group === g); if (!ms.length) return '';
    return `<tr class="group"><td colspan="6">${esc(gname)}</td></tr>` + ms.map(m => {
      // Row charts show the last 5 fiscal years (Joshua, 2026-12-14); the quarterly view is in the metric's details.
      const spark = (m.annual ?? (m.fiscal_years ?? m.series).slice(m.fiscal_years ? -5 : 0)).map(f => f.available ? f.value : undefined);
      const when = m.latest.available ? (m.latest.period?.type === 'TTM' ? 'TTM' : m.annual ? `FY ${m.latest.period.end.slice(0, 4)}` : esc(m.latest.period?.end ?? '')) : '';
      const extra = m.cagr5 ? `5y growth ${val(m.cagr5)}` : m.change5 ? `5y change ${val(m.change5)}` : m.average ? `5y avg ${val(m.average)}${m.average.available ? ` <span class="muted">(${m.average.min.toFixed(1)}% to ${m.average.max.toFixed(1)}%)</span>` : ''}` : '';
      const tr = m.trend.available ? `<span class="tone ${esc(m.trend.tone)}">${val(m.trend, esc(m.trend.label))}${arrow(m.trend.move)}</span>` : `<span class="na" title="${esc(m.trend.reason)}">${m.annual ? 'see 5y avg' : 'n/a'}</span>`;
      return `<tr class="m-row"><td><button type="button" class="m-open" data-m="${esc(m.id)}" aria-expanded="false"><span class="caret">▸</span>${esc(m.name)}</button> <span class="muted small">${when}</span></td><td>${val(m.latest)}</td><td>${changeText(m.change)}</td><td class="spark">${sparkline(spark, {label: `${m.name}, ${m.annual || m.fiscal_years ? 'last 5 fiscal years' : 'last 20 quarters'}`, format: v => short(v, (m.latest.available ? m.latest : (m.annual ?? m.series).find(f => f.available))?.unit)})}</td><td>${tr}</td><td class="small">${extra}</td></tr><tr class="m-detail" data-m="${esc(m.id)}" hidden><td colspan="6"></td></tr>`;
    }).join('');
  }).join('');
}
// One metric's filed figures, opened from its Part 1 row: a chart and the values, annual or quarterly.
const fmtPeriod = f => f.period.type === 'FY' ? `FY ${f.period.end}` : f.period.type === 'I' ? f.period.end : `Quarter ending ${f.period.end}`;
function metricDetail(m, mode) {
  const annualOnly = !m.series, list = annualOnly ? m.annual : mode === 'annual' ? m.fiscal_years ?? [] : m.series;
  const unit = (list.find(f => f.available) ?? {}).unit;
  const pts = list.filter(f => f.available).map(f => [f.period.end, f.value]);
  const tabs = annualOnly ? '<span class="small muted">Annual only: returns on capital use fiscal-year figures</span>'
    : `<div class="tabs m-mode">${['annual', 'quarterly'].map(k => `<button type="button" data-mode="${k}" aria-pressed="${k === mode}">${k === 'annual' ? 'Annual' : 'Quarterly'}</button>`).join('')}</div>`;
  const keep = annualOnly ? list.length : mode === 'annual' ? 5 : 8, recent = list.slice(-keep), older = list.slice(0, -keep);
  const rows = fs => [...fs].reverse().map(f => `<tr><td>${esc(fmtPeriod(f))}</td><td class="num">${val(f)}</td></tr>`).join('');
  const chart = pts.length >= 2 ? lineChart({label: `${m.name}, ${mode}`, series: [{name: m.name, points: pts, gapDays: mode === 'annual' || annualOnly ? 400 : 100}],
    ...(mode === 'annual' && !annualOnly && pts.length > 5 ? {ranges: [{id: '5y', label: '5Y', years: 5}, {id: 'all', label: 'All'}], range: '5y'} : {}),
    format: v => short(v, unit), footnote: `${esc(m.name)}, ${annualOnly || mode === 'annual' ? 'each filed fiscal year' : 'each quarter (fourth quarters = full year minus nine months)'} · SEC 10-K and 10-Q filings · select a value for its source`})
    : `<p class="muted small">Not enough ${mode} values for a chart.</p>`;
  return `<div class="m-body">${tabs}${chart}
    <div class="scroll"><table class="m-figs"><thead><tr><th>Period</th><th class="num">${esc(m.name)}</th></tr></thead><tbody>${rows(recent)}</tbody></table></div>
    ${older.length ? `<details class="older"><summary class="small">${mode === 'annual' ? `Older years (${older.length}; trend calls use only the last 5)` : `Older quarters (${older.length})`}</summary><table class="m-figs"><tbody>${rows(older)}</tbody></table></details>` : ''}</div>`;
}
function wireMetricRows(tbody, p) {
  const byId = Object.fromEntries(p.metrics.map(m => [m.id, m]));
  tbody.onclick = e => {
    // The name, or anywhere on the row except a number (which opens its source), opens and closes the details.
    const open = e.target.closest('.m-open') ?? (!e.target.closest('.src, a, .na') ? e.target.closest('tr.m-row')?.querySelector('.m-open') : null), tab = e.target.closest('.m-mode button');
    if (open) {
      const row = tbody.querySelector(`tr.m-detail[data-m="${open.dataset.m}"]`), show = row.hidden;
      row.hidden = !show; open.setAttribute('aria-expanded', show); open.querySelector('.caret').textContent = show ? '▾' : '▸';
      if (show && !row.dataset.mode) { row.dataset.mode = 'annual'; row.firstElementChild.innerHTML = metricDetail(byId[open.dataset.m], 'annual'); }
    } else if (tab) {
      const row = tab.closest('tr.m-detail'); row.dataset.mode = tab.dataset.mode;
      row.firstElementChild.innerHTML = metricDetail(byId[row.dataset.m], tab.dataset.mode);
    }
  };
}
function analystBlock(a) {
  if (!a?.available) return `<p class="small muted">Analyst ratings: ${esc(a?.reason ?? 'not available')}</p>`;
  const w = n => (n / a.total * 100).toFixed(1);
  return `<div class="card analyst"><div class="label">Analyst ratings · Finnhub, ${esc(a.source.month.slice(0, 7))}</div>
    <div><span class="good">${a.buy} buy</span> · <span class="neutral">${a.hold} hold</span> · <span class="bad">${a.sell} sell</span> → ${val(a, `${a.value}% buy`)}</div>
    <div class="bar" role="img" aria-label="${a.buy} buy, ${a.hold} hold, ${a.sell} sell"><i style="width:${w(a.buy)}%;background:var(--good)"></i><i style="width:${w(a.hold)}%;background:var(--neutral)"></i><i style="width:${w(a.sell)}%;background:var(--bad)"></i></div>
    <div class="small muted">${esc(a.note)}</div></div>`;
}
function part1(p) {
  if (!p) return '<p class="muted">Part 1 is not in this build.</p>';
  const counts = Object.fromEntries(Object.keys(TIER_RANK).map(t => [t, p.metrics.filter(m => TIER_RANK[m.tier] <= TIER_RANK[t]).length]));
  const id = `p1${++factId}`;
  setTimeout(() => { const tabs = document.getElementById(`${id}-t`); if (!tabs) return; wireMetricRows(document.getElementById(`${id}-b`), p);
    tabs.onclick = e => { const b = e.target.closest('button'); if (!b) return; tabs.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      document.getElementById(`${id}-b`).innerHTML = part1Rows(p, b.dataset.t); }; });
  const q = p.quarters;
  return `<div class="tabs" id="${id}-t" style="margin-bottom:8px">${Object.keys(TIER_RANK).map(t => `<button type="button" data-t="${t}" aria-pressed="${t === 'basic'}">${t[0].toUpperCase() + t.slice(1)} ${counts[t]}</button>`).join('')}</div>
    <div class="scroll"><table class="metrics"><thead><tr><th>Metric</th><th>Latest</th><th>vs a year ago</th><th>5 fiscal years</th><th>Trend</th><th></th></tr></thead><tbody id="${id}-b">${part1Rows(p, 'basic')}</tbody></table></div>
    <p class="small muted" style="margin:6px 0 0">Select a metric's name to see its filed figures, annual or quarterly.</p>
    <p class="foot">SEC 10-Q and 10-K filings, ${esc(q[0]?.end ?? '')} to ${esc(q.at(-1)?.end ?? '')}; fourth quarters derived as full year minus nine months · ${esc(p.method)} · trend rule ${esc(p.trend_rule.version)}: ${esc(p.trend_rule.text)}</p>
    ${analystBlock(p.analyst)}`;
}

// ---------- Part 2: company description (DESC-1: the company's own words from its 10-K) ----------
function part2(d) {
  if (!d) return '<p class="muted">Part 2 is not in this build.</p>';
  const facts = [
    d.sic_description ? `<div><span class="muted small">SEC industry</span><br>${esc(d.sic_description)} <span class="muted small">(SIC ${esc(String(d.sic).padStart(4, '0'))})</span></div>` : '',
    d.address ? `<div><span class="muted small">Headquarters</span><br>${esc(d.address)}${d.phone ? ` · ${esc(d.phone)}` : ''}</div>` : '',
    d.website ? `<div><span class="muted small">Website</span><br><a href="${esc(/^https?:/.test(d.website) ? d.website : `https://${d.website}`)}" target="_blank" rel="noopener">${esc(d.website)}</a></div>` : '',
  ].filter(Boolean).join('');
  const i = d.item1, src = i?.source;
  const filed = src ? `<a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.form)} filed ${esc(src.filed)}</a>${src.period_end ? ` for the year ended ${esc(src.period_end)}` : ''}` : '';
  const quote = i?.available
    ? `<blockquote class="quote10k">${i.paragraphs.map(p => `<p>${esc(p)}</p>`).join('')}${i.complete ? '' : '<p class="muted">[…]</p>'}</blockquote>
      <p class="foot">${esc(d.method)}: ${esc(i.label)}. ${esc(i.heading)}, ${filed}. Quoted: the first ${esc(i.words_quoted)} of ${esc(i.words_in_item)} words; the rest is in the filing.</p>`
    : `<p class="muted">10-K description: ${esc(i?.reason ?? 'not available')}${filed ? ` (${filed})` : ''}</p>`;
  // Two sections that open and close on their own: the filed description, then Claude's short read.
  const sub = (title, body) => `<details class="sub" open><summary><h3>${title}</h3></summary>${body}</details>`;
  return `<div class="grid facts">${facts}</div>${sub('Company description <span class="muted small">(from the 10-K)</span>', quote)}${aiSummary(d.ai_summary, sub)}`;
}

// Part 2 stage 2 (AI-2): Claude's short read of the 10-K (edge, risks, changes); every item cites the filing
// paragraphs it quotes, and the cited passages are shown below word for word.
function aiSummary(a, sub) {
  if (!a) return '';
  const title = 'Claude\'s summary <span class="tag ai-tag">AI</span>';
  if (!a.available) return sub(title, `<p class="muted small">${esc(a.reason)}</p>`);
  const id = `ai${++factId}`;
  const cites = x => x.cites.map(c => `<a href="#" class="cite" data-ai="${id}" data-p="${esc(c.id)}" title="${esc(`"${c.quote}"`)}">${esc(c.id)}</a>`).join('');
  const field = f => `<div class="ai-field"><div class="label">${esc(f.title)}</div>${f.items.length
    ? `<ul class="ai">${f.items.map(x => `<li>${esc(x.text)} ${cites(x)}</li>`).join('')}</ul>` : `<p class="muted small">${esc(f.note)}</p>`}</div>`;
  const src = a.source, prior = a.prior_source, u = a.usage;
  const link = s => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.form)} filed ${esc(s.filed)}</a>`;
  const where = p => p.removed ? 'last year\'s 10-K, no longer in the latest' : `${p.section === '1A' ? 'Item 1A. Risk Factors' : 'Item 1. Business'}${p.new ? ', new this year' : ''}`;
  return sub(title, `<div class="ai-grid">${a.fields.map(field).join('')}</div>
    <details class="older" id="${id}"><summary>Cited passages from the 10-K (${a.passages.length})</summary>
      ${a.passages.map(p => `<blockquote class="quote10k" data-p="${esc(p.id)}"><p><b>${esc(p.id)}</b> <span class="muted small">${esc(where(p))}</span><br>${esc(p.text)}</p></blockquote>`).join('')}</details>
    <p class="foot">${esc(a.method)}: ${esc(a.label)} Model ${esc(a.model)}, written ${esc(a.generated_at.slice(0, 10))} from ${src ? link(src) : 'the 10-K'}${prior ? `, compared with ${link(prior)}` : ''}${u ? `; ${Number(u.input_tokens).toLocaleString('en-US')} tokens in, ${Number(u.output_tokens).toLocaleString('en-US')} out` : ''}.${a.removed.length ? ` ${a.removed.length} item${a.removed.length > 1 ? 's' : ''} dropped by the quote check: ${a.removed.map(r => `${esc(r.field)} (${esc(r.reason)})`).join('; ')}.` : ''}</p>`);
}
document.addEventListener('click', e => {
  const c = e.target.closest('a.cite'); if (!c) return;
  e.preventDefault();
  const box = document.getElementById(c.dataset.ai); if (!box) return;
  box.open = true;
  const q = box.querySelector(`blockquote[data-p="${c.dataset.p}"]`);
  box.querySelectorAll('blockquote').forEach(b => b.classList.toggle('hit', b === q));
  q?.scrollIntoView({behavior: 'smooth', block: 'center'});
});

// ---------- Part 3: fair value (stage 1: P/E comparisons, VAL-2) ----------
function part3(p3) {
  const h = p3?.own_pe;
  if (!h?.available) return `<p class="muted">Own-history P/E: ${esc(h?.reason ?? 'not in this build')}</p>${marketPart(p3?.market, h)}${checksPart(p3?.checks, p3?.management)}${financePart(p3?.finance)}`;
  const cap = Math.round(h.p75.value * 3), capped = h.chart.some(p => p[1] > cap);
  const chart = lineChart({
    label: 'P/E over the last 5 years against its own median and middle half',
    series: [{name: 'P/E', points: h.chart, gapDays: 12}, {name: `5-year median ${h.median.value}×`, points: h.chart.map(([d]) => [d, h.median.value]), dash: true, color: 'var(--series-2)'}],
    band: {name: '25th to 75th percentile', points: h.chart.map(([d]) => [d, h.p25.value, h.p75.value])},
    ranges: [{id: '1y', label: '1Y', years: 1}, {id: '5y', label: '5Y', years: 5}], range: '5y',
    format: v => `${v.toFixed(0)}×`, yCap: cap, xEnd: h.last_day,
    footnote: `${esc(h.method)}: ${esc(h.formula)}.${capped ? ` The axis stops at ${cap}× (three times the 75th percentile); higher values, from earnings near zero, run off the top and show in the tooltip.` : ''} Gaps in the line are days with no P/E. Only figures filed by each day are used; fourth quarters derived from the 10-K. ${esc(h.note)}${h.splits.length ? ` Splits applied: ${h.splits.map(x => `${esc(x.date)} ${esc(Number(x.factor.toFixed(2)))}:1`).join(', ')}.` : ''}`,
  });
  return `<h3>Against its own history</h3>
    <div class="grid">${card('P/E now', h.current)}${card('5-year median', h.median)}<div class="card"><div class="label">Middle half of 5 years</div><div class="value">${val(h.p25, `${h.p25.value.toFixed(1)}×`)}–${val(h.p75, `${h.p75.value.toFixed(1)}×`)}</div><div class="small muted">25th to 75th percentile</div></div>${card('Cheaper than today on', h.rank, '<div class="small muted">of the last 5 years\' trading days</div>')}</div>
    <div style="margin-top:10px">${chart}</div>
    ${marketPart(p3.market, h)}${checksPart(p3.checks, p3.management)}${financePart(p3.finance)}`;
}

// Against the S&P 500 and the company's Fama-French sector (VAL-3).
const times = f => f?.available ? `${f.value.toFixed(2)}×` : undefined;
function coverLine(f) { const c = f?.coverage; return c ? `<div class="small muted" title="${c.members} of ${c.members_total} members, ${c.share_of_weight_pct}% of the weight${c.losses ? `, ${c.losses} with losses` : ''}">${c.members}/${c.members_total} members · ${Math.round(c.share_of_weight_pct)}% of weight</div>` : ''; }
function vsLine(f, what) {
  if (!f?.available) return '';
  const pct = Math.round((f.value - 1) * 100);
  return `<div class="small muted">${pct === 0 ? `in line with ${what}` : `${Math.abs(pct)}% ${pct > 0 ? 'above' : 'below'} ${what}`}</div>`;
}
const vsCard = (label, f, what) => `<div class="card"><div class="label">${label}</div><div class="value">${val(f, times(f))}</div>${reasonLine(f)}${vsLine(f, what)}</div>`;
function marketPart(m, own) {
  if (!m?.available) return `<h3>Against the S&amp;P 500 and its sector</h3><p class="muted">${esc(m?.reason ?? 'Not in this build')}</p>`;
  const sec = m.sector_info ? `${esc(m.sector_info.code)}` : 'Sector';
  const h = m.history.rows;
  const chart = h.length >= 2 ? lineChart({
    label: 'P/E of the company, the S&P 500 and its sector, from the nightly batch',
    series: [{name: 'Company', points: h.filter(r => r[3] != null).map(r => [r[0], r[3]])}, {name: 'S&P 500', points: h.map(r => [r[0], r[1]]), color: 'var(--series-2)'},
      ...(m.sector_info ? [{name: `${m.sector_info.code} sector`, points: h.filter(r => r[2] != null).map(r => [r[0], r[2]]), dash: true, color: 'var(--text-2)'}] : [])],
    format: v => `${v.toFixed(0)}×`,
    footnote: `${esc(m.method)}: nightly S&amp;P 500 batch since ${esc(m.history.start)}. The company line is its own P/E (VAL-2) on the same days.`,
  }) : `<p class="small muted">The nightly history of the S&amp;P 500 and sector P/E starts ${esc(m.history.start ?? m.price_date)}; its chart appears once there are two nights.</p>`;
  return `<h3>Against the S&amp;P 500 and its sector</h3>
    <div class="grid">${card('P/E now', own?.current ?? {available: false, reason: own?.reason}, '<div class="small muted">price over the last 4 quarters\' earnings</div>')}${card('S&amp;P 500 P/E', m.index, coverLine(m.index))}${card(`${sec} sector P/E`, m.sector, coverLine(m.sector))}
      ${vsCard('Against the S&amp;P 500', m.vs_index, 'the index')}${vsCard(`Against the ${sec} sector`, m.vs_sector, 'the sector')}</div>
    <div style="margin-top:10px">${chart}</div>
    <p class="foot">${esc(m.method)}: ${esc(m.formula)}. S&amp;P 500 members from the SPY holdings of ${esc(m.holdings_as_of)}; prices from Finnhub on ${esc(m.price_date)}; earnings from SEC filings; sectors from each member's SIC code grouped by the Fama-French 12 map. Members that fail a check are left out of both sums and listed on the home page.</p>`;
}

// Buffett-style checks (VAL-4): durability, owner earnings, value range and fixed verdict words.
const VERDICT_TONE = {'at a discount': 'good', fair: 'neutral', expensive: 'bad'};
// The average return on capital over the years measured, shown whatever the check's result.
function avgLine(c) {
  if (c.average_percent == null) return '';
  const yrs = c.average_years === 1 ? `in FY ${c.average_to.slice(0, 4)}` : `over ${c.average_years} years, FY ${c.average_from.slice(0, 4)} to ${c.average_to.slice(0, 4)}`;
  return `<div class="small">averaged <b class="${c.average_percent > 0 ? '' : 'bad'}">${c.average_percent.toLocaleString('en-US', {maximumFractionDigits: 1})}%</b> a year ${yrs}</div>`;
}
function checkRow(name, c) {
  if (!c.available) return `<tr><td>${esc(name)}${c.rule ? `<div class="small muted">${esc(c.rule)}</div>` : ''}</td><td><span class="na">n/a</span></td><td class="small muted">${esc(c.reason)}${avgLine(c)}${c.note ? `<div class="small muted">${esc(c.note)}</div>` : ''}</td></tr>`;
  const f = {...c, unit: undefined}, shown = typeof c.value === 'number' ? val(f, `${c.value.toLocaleString('en-US', {maximumFractionDigits: 2})}`) : c.pass || c.no_ratio ? '' : '<span class="bad">∞</span>';
  return `<tr><td>${esc(name)}<div class="small muted">${esc(c.rule)}</div></td><td class="${c.pass ? 'good nowrap' : 'bad'}">${c.pass ? '✓ pass' : `✗ ${esc(c.failure ?? 'fail')}`}</td><td>${shown} <span class="muted small">${esc(c.unit)}</span>${avgLine(c)}${c.note ? `<div class="small muted">${esc(c.note)}</div>` : ''}${c.trend_points_per_year != null ? `<div class="small muted">trend ${c.trend_points_per_year >= 0 ? '+' : ''}${c.trend_points_per_year} pts a year; lowest to highest ${c.range_points} pts</div>` : ''}</td></tr>`;
}
function rangeBar(v) {
  const share = (r, label) => ({available: true, value: r.per_share, unit: 'USD/shares', calculation: {formula: `${v.calculation.formula}; ${label}: r = ${r.discount_rate}%, equity value ${money(r.equity_value)}`, method: v.calculation.method}, inputs: v.inputs});
  const mos = {available: true, value: v.margin_of_safety_price, unit: 'USD/shares', calculation: {formula: 'middle value x (1 - margin of safety)', method: v.calculation.method}, inputs: [{name: 'middle value', value: v.middle.per_share}]};
  // A price scale split into the three verdict zones (at a discount / fair / expensive), with the
  // estimated worth range drawn over it and a pin at today's price.
  const top = Math.max(v.high.per_share, v.price) * 1.12, x = n => Math.min(100, Math.max(0, n / top * 100));
  const m = x(v.margin_of_safety_price), h = x(v.high.per_share), lo = x(v.low.per_share), p = x(v.price);
  const usd = n => `$${Math.round(n).toLocaleString('en-US')}`;
  const zone = (cls, from, to, name) => `<div class="pz-zone ${cls}" style="left:${from}%;width:${to - from}%">${to - from > (name.length > 5 ? 24 : 12) ? `<span>${name}</span>` : ''}</div>`;
  return `<div class="pscale" role="img" aria-label="Price ${usd(v.price)} against an estimated worth of ${usd(v.low.per_share)} to ${usd(v.high.per_share)}; at a discount below ${usd(v.margin_of_safety_price)}, expensive above ${usd(v.high.per_share)}">
      <div class="pz-pin" style="left:${p}%"><span class="${p > 70 ? 'r' : p < 30 ? 'l' : ''}">Price ${usd(v.price)}</span></div>
      <div class="pz-bar">${zone('good', 0, m, 'discount')}${zone('neutral', m, h, 'fair')}${zone('bad', h, 100, 'expensive')}
        <div class="pz-worth" style="left:${lo}%;width:${h - lo}%"></div><div class="pz-now" style="left:${p}%"></div></div>
      <div class="pz-ticks"><span style="left:${m}%">${usd(v.margin_of_safety_price)}</span><span style="left:${lo}%" class="${lo - m < 12 ? 'hide' : ''}">${usd(v.low.per_share)}</span><span style="left:${h}%">${usd(v.high.per_share)}</span></div>
      <div class="pz-key small muted"><i class="sw worth"></i>estimated worth ${usd(v.low.per_share)}–${usd(v.high.per_share)} · buy-below mark ${usd(v.margin_of_safety_price)}</div></div>
    <div class="grid" style="margin-top:8px">
      ${`<div class="card"><div class="label">Value range per share</div><div class="value">${val(share(v.low, 'low'))}–${val(share(v.high, 'high'))}</div><div class="small muted">what the cash is worth per share if you ask ${v.high.discount_rate}% to ${v.low.discount_rate}% a year</div></div>`}
      <div class="card"><div class="label">Middle value</div><div class="value">${val(share(v.middle, 'middle'))}</div><div class="small muted">the midpoint, asking ${v.middle.discount_rate}% a year</div></div>
      <div class="card"><div class="label">Buy-below mark</div><div class="value">${val(mos)}</div><div class="small muted">buy-below mark: midpoint less 25% for safety</div></div>
      <div class="card"><div class="label">Price</div><div class="value">${val({available: true, value: v.price, unit: 'USD/shares', period: {end: v.price_date}})}</div><div class="small muted">share price at the close on ${esc(v.price_date)}</div></div></div>`;
}
// How owner earnings are built: each step with its figure, so the growth-spending estimate is visible.
function oeSteps(oe) {
  if (!oe?.available) return '';
  const $ = v => val({available: true, value: v, unit: 'USD'}), get = n => oe.inputs.find(i => i.name.startsWith(n))?.value;
  const s = oe.capex_split, rows = [['Net income', '', $(get('net income'))], ['+ Depreciation and amortization', 'non-cash cost added back', $(get('depreciation'))],
    ['− All capital spending', '', $(get('capital spending'))]];
  if (s.available) {
    const ratio = (s.ratio * 100).toFixed(1), years = s.inputs.filter(i => i.name.startsWith('net PP&E')).length;
    rows.push(['+ Spending to grow, left out', s.case === 'normal'
      ? `${ratio}% (plant per dollar of sales, ${years}-year average) × ${$(s.sales_rise)} rise in sales`
      : `${ratio}% plant per dollar of sales; ${esc(s.case)}`, $(s.growth_capex)]);
  } else rows.push(['+ Spending to grow, left out', `not estimated: ${esc(s.reason)}`, $(0)]);
  rows.push(['= Owner earnings', s.available ? `with all capital spending counted it would be ${$(oe.all_capex_value)}` : '', $(oe.value)]);
  return `<div class="scroll"><table class="metrics oe-steps"><tbody>${rows.map(([a, b, c], i) => `<tr${i === rows.length - 1 ? ' class="total"' : ''}><td>${a}${b ? `<div class="small muted">${b}</div>` : ''}</td><td class="num">${c}</td></tr>`).join('')}</tbody></table></div>`;
}
// Management checks (MGMT-1): what management did with the owners' money, against fixed bars.
// Shown only; they do not change the verdict.
function mgmtPart(m) {
  if (!m) return '';
  const c = m.checks, yrs = m.window ? ` FY ${m.window.start.slice(0, 4)} to ${m.window.end.slice(0, 4)},` : '';
  return `<h3>Management <span class="muted small">(${esc(m.summary)}; shown only, not in the verdict)</span></h3>
    <p class="small muted" style="margin:0 0 8px">What management did with the owners' money over the last 5 fiscal years,${esc(yrs)} each against a fixed bar.</p>
    <div class="scroll"><table class="metrics checks4 mgmt"><thead><tr><th>Check and rule</th><th>Result</th><th>Value</th></tr></thead><tbody>
      ${checkRow('Value from profit kept', c.value_kept)}${checkRow('Return on new capital', c.new_capital)}${checkRow('Share count', c.dilution)}${checkRow('Buyback prices', c.buybacks)}${checkRow('Write-offs', c.write_offs)}${checkRow('Earnings backed by cash', c.cash_backing)}</tbody></table></div>
    <p class="foot">${esc(m.method)}. Market value at a year end = closing price × diluted shares for that year. Share counts and prices are put on today's share basis using the stock splits in the price history${m.splits?.length ? ` (${m.splits.map(s => `${esc(s.date)}: ${s.factor} for 1`).join(', ')})` : ''}${m.ignored_adjustments?.length ? `; price adjustments that are not whole-number splits, such as spin-offs, are left out (${m.ignored_adjustments.map(s => `${esc(s.date)}: ${s.factor}`).join(', ')})` : ''}. A year with no dividends, buybacks, acquisitions or write-offs filed counts as zero.</p>`;
}
function checksPart(k, mgmt) {
  if (!k) return '';
  const d = k.durability, v = k.value_range, w = k.verdict, m = k.macro;
  const tn = !v.available ? 'neutral' : w.durability === 'not durable' ? 'warn' : VERDICT_TONE[w.price_word];
  const yieldCard = k.owner_earnings_yield.available
    ? card('Owner earnings yield', k.owner_earnings_yield, `<div class="small muted">that cash as a share of the company's market value</div><div class="small">vs 10-year Treasury ${val(k.owner_earnings_yield.vs_10y)}</div>`) : card('Owner earnings yield', k.owner_earnings_yield);
  const g = k.growth;
  const macroLine = [
    m.ten_year.available ? `discount rate starts from the 10-year Treasury, ${val({...m.ten_year, unit: 'percent'})} on ${esc(m.ten_year.period.end)}` : `10-year Treasury: ${esc(m.ten_year.reason)}`,
    m.long_run?.available ? `after 10 years the cash grows at CBO's long-run nominal GDP growth, ${val(m.long_run)} a year (${esc(m.long_run.period.start)} to ${esc(m.long_run.period.end)}, ${esc(m.long_run.source.vintage)})` : `long-run growth: ${esc(m.long_run?.reason ?? 'not loaded')}`,
    m.nominal_gdp_now.available ? `nominal GDP grew ${val({...m.nominal_gdp_now, unit: 'percent'})} over the four quarters to ${esc(m.nominal_gdp_now.period.end)} (shown for context, not used)` : '',
  ].filter(Boolean).join('; ');
  return `<h3>Buffett-style checks <span class="muted small">(stage 2, ${esc(k.method)})</span></h3>
    <div class="card verdict ${esc(tn)}"><div class="label">Verdict, from fixed rules</div><div class="value">${tone(tn, w.word)}</div><div class="small muted">${esc(w.reason ?? `Price is ${w.price_word}; ${w.durability}.`)}</div></div>
    <h3>Durability <span class="muted small">(${esc(d.summary)})</span></h3>
    <div class="scroll"><table class="metrics checks4"><thead><tr><th>Check and rule</th><th>Result</th><th>Value</th></tr></thead><tbody>
      ${checkRow('Returns on capital', d.checks.roic)}${checkRow('Gross margin trend', d.checks.margins)}${checkRow('Debt load', d.checks.debt)}</tbody></table></div>
    ${mgmtPart(mgmt)}
    <h3>Price vs. estimated worth</h3>
    <p class="small muted" style="margin:0 0 8px">How much cash the business makes for its owners, and what a steady stream of that cash would be worth today, set against the share price.</p>
    <div class="grid">${card('Owner earnings (TTM)', k.owner_earnings, '<div class="small muted">cash left for owners in the last 12 months, after the spending needed to keep the business as it is</div>')}${yieldCard}${card('Growth used', g, g.available ? `<div class="small muted">${g.capped ? `the company's 5-year sales growth was ${g.company_value}%, capped at ${g.cap}% for year 1,` : `the company's 5-year sales growth for year 1,`} easing to ${g.long_run.value}% (the economy's long-run growth, per CBO) by year ${g.stage_years} and staying there</div>` : '')}</div>
    <details class="oe-how"><summary class="small">How owner earnings are worked out</summary>${oeSteps(k.owner_earnings)}</details>
    ${v.available ? `<div style="margin-top:10px">${rangeBar(v)}</div>` : `<p class="muted">Value range: ${esc(v.reason)}</p>`}
    <p class="foot">${esc(k.method)}. Owner earnings: ${esc(k.owner_earnings_text)}. Value: ${esc(k.rules.model)}; ${esc(k.rules.discount)} (4 to 6 points); g = ${esc(k.rules.growth)}. Per-share values scale equity value by today's price over market cap. This is a range, not a price target. ${esc(k.rules.verdict)}</p>
    <p class="foot">Macro tie-ins: ${macroLine}. Measured inflation and GDP sensitivity and balance-sheet rate exposure are not in this stage.</p>`;
}

// Finance companies (FIN-1): no Buffett-style checks; book value, return on equity and price to book.
function financePart(f) {
  if (!f) return '';
  const years = (f.book_value_growth.series ?? []).map(b => b.end), roeBy = new Map((f.roe_average.series ?? []).map(r => [r.end, r]));
  const bvBy = new Map((f.book_value_growth.series ?? []).map(b => [b.end, b]));
  const ends = [...new Set([...years, ...roeBy.keys()])].sort();
  const table = ends.length ? `<div class="scroll"><table class="metrics fin"><thead><tr><th>Fiscal year</th><th>Book value per share</th><th>Return on equity</th></tr></thead><tbody>
      ${ends.map(e => `<tr><td>FY ${esc(e.slice(0, 4))} <span class="muted small">to ${esc(e)}</span></td><td class="num" data-label="Book value / share">${val(bvBy.get(e))}</td><td class="num" data-label="Return on equity">${val(roeBy.get(e))}</td></tr>`).join('')}</tbody></table></div>` : '';
  const avg = f.roe_average.available ? `<div class="small muted">plain average over ${f.roe_average.years} fiscal years, FY ${esc(f.roe_average.from.slice(0, 4))} to ${esc(f.roe_average.to.slice(0, 4))}</div>` : '';
  return `<h3>Finance company <span class="muted small">(${esc(f.method)})</span></h3>
    <div class="card verdict neutral"><div class="label">Durability, worth and verdict</div><div class="value">${tone('neutral', 'not covered')}</div><div class="small muted">${esc(f.reason)}</div></div>
    <div class="grid" style="margin-top:10px">${card('Book value per share', f.book_value_per_share, '<div class="small muted">common equity per share, latest balance sheet</div>')}
      ${card('Book value growth', f.book_value_growth, f.book_value_growth.available ? `<div class="small muted">per share, a year, FY ${esc(f.book_value_growth.period.start.slice(0, 4))} to ${esc(f.book_value_growth.period.end.slice(0, 4))}</div>` : '')}
      ${card('Price / book', f.price_to_book, '<div class="small muted">market value over common equity</div>')}
      ${card('Return on equity (TTM)', f.roe_ttm, '<div class="small muted">last 12 months\' net income over latest common equity</div>')}
      ${card('Return on equity, average', f.roe_average, avg)}</div>
    ${table ? `<div style="margin-top:10px">${table}</div>` : ''}
    <p class="foot">${esc(f.method)}. Common equity is shareholders' equity less preferred stock. Return on equity for a year is net income over the average of opening and closing common equity (net income still includes any preferred dividends); book value per share at a year end is common equity over that year's weighted average diluted shares (or net income over diluted EPS where no share count is filed). Price / book here uses common equity, so it can differ from the Valuation section's figure. ${esc(f.gains_note)}</p>`;
}

// Day change from the last two daily closes in the build's price data (raw close, so a split day
// shows its split; the dialog names both inputs).
function dayChange(c) {
  const p = c.chart, a = p.at(-2), b = p.at(-1);
  if (!a || !b || Date.parse(b[0]) - Date.parse(a[0]) > 5 * 864e5) return {available: false, reason: 'Fewer than two recent daily closes'};
  return {available: true, value: Number(((b[2] / a[2] - 1) * 100).toFixed(2)), unit: 'percent', period: {start: a[0], end: b[0]},
    calculation: {formula: 'adj_close(last) / adj_close(previous) - 1', method: c.chart_method?.id ?? 'PX-1'},
    inputs: [{name: `Adjusted close ${a[0]}`, value: a[2], source: {publisher: 'Tiingo', date: a[0]}}, {name: `Adjusted close ${b[0]}`, value: b[2], source: {publisher: 'Tiingo', date: b[0]}}]};
}
// The newest 10-K or 10-Q behind any statement line.
function latestFiling(lines) {
  let best;
  for (const l of Object.values(lines)) for (const f of l.series ?? []) {
    const s = f.source; if (s?.filed && /^10-[KQ]/.test(s.form ?? '') && (!best || s.filed > best.filed)) best = s;
  }
  return best;
}

async function company(t) {
  let c;
  try { c = await get(`data/companies/${encodeURIComponent(t)}.json`); }
  catch (e) { if (e.status === 404) return lookupStart(t); throw e; }
  const v = c.valuation, s = c.summary, h = v.history;
  const spread = v.earnings_yield_spread;
  const day = dayChange(c);
  const filing = latestFiling(c.statements.lines);
  app.innerHTML = `<h1>${esc(c.ticker)} <span class="muted">${esc(c.name)}</span></h1>
    <div class="quote">${c.price.available ? `<span class="price">${val({...c.price, value: c.price.close, unit: 'USD/shares'})}</span> ${day.available ? `<span class="${day.value > 0 ? 'good' : day.value < 0 ? 'bad' : 'neutral'}">${arrow(day.value > 0 ? 'up' : day.value < 0 ? 'down' : 'flat')} ${val(day, `${day.value >= 0 ? '+' : ''}${day.value.toFixed(2)}%`)}</span>` : ''} <span class="muted small">close ${esc(c.price.date)}</span>` : `<span class="muted">Price: ${esc(c.price.reason)}</span>`}</div>
    <p class="sub">${c.sector?.id ? `<a href="#/sector/${esc(c.sector.id)}">${esc(c.sector.name)}</a> <span title="${esc(c.sector.basis)}">(Fama-French ${esc(c.sector.ff)} ${esc(c.sector.code)}, SIC ${esc(String(c.sector.sic).padStart(4, '0'))})</span>` : `Sector: ${esc(c.sector?.reason)}`}
      · ${esc(c.profile.sic_description ?? '')} · CIK <a href="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${esc(c.cik)}" target="_blank" rel="noopener">${esc(c.cik)}</a>
      · ${filing ? `latest filing <a href="${esc(filing.url)}" target="_blank" rel="noopener">${esc(filing.form)} ${esc(filing.filed)}</a>` : 'no filing found'}</p>
    <h2>Price</h2>${priceChart(c.chart, c.chart_method)}
    <div class="grid g3" style="margin-top:10px">${card('1-year total return', c.returns['1y'])}${card('3-year total return', c.returns['3y'])}${card('5-year total return', c.returns['5y'])}</div>
    <h2>Valuation <span class="muted small">(VAL-1)</span></h2>
    <div class="grid g3">${card('Market cap', v.market_cap)}${card('Enterprise value', v.enterprise_value)}${card('P/E (TTM)', v.pe_ttm, h.available && h.pe.available ? `<div class="small muted">FY range ${h.pe.min}× to ${h.pe.max}×, median ${h.pe.median}× (${h.pe.years} yrs)</div>` : '')}
      ${card('EV / EBIT (TTM)', v.ev_ebit_ttm)}${card('EV / sales (TTM)', v.ev_sales_ttm)}${card('Price / book', v.pb)}${card('Free cash flow yield', v.fcf_yield_ttm)}${card('Dividend yield', v.dividend_yield_ttm)}
      ${spread.available ? card('Earnings yield', spread.earnings_yield, `<div class="small">vs 10y Treasury ${val(spread.vs_10y_nominal)} · vs 10y real ${val(spread.vs_10y_real)}</div>`) : card('Earnings yield', spread)}</div>
    <details class="part" data-part><summary><h2>Part 1: Financials <span class="muted small">(${esc(c.part1?.method ?? '')})</span></h2></summary>${part1(c.part1)}</details>
    <details class="part" data-part><summary><h2>Part 2: Company <span class="muted small">(${esc(c.part2?.method ?? '')}${c.part2?.ai_summary?.method ? `, ${esc(c.part2.ai_summary.method)}` : ''})</span></h2></summary>${part2(c.part2)}</details>
    <details class="part" data-part><summary><h2>Part 3: Fair value <span class="muted small">(VAL-2, VAL-3, ${esc(c.part3?.finance?.method ?? c.part3?.checks?.method ?? 'VAL-4')})</span></h2></summary><p class="disclaimer note">Not investment advice. The verdicts and value ranges below come from fixed formulas run on public data. They are not a recommendation to buy or sell, and they can be wrong.</p>${part3(c.part3)}</details>
    <details class="part" data-part="macro"><summary><h2>Macro links</h2></summary>${backdrop(c.backdrop)}</details>
    <h2>Data checks</h2>
    <ul class="small checks">${c.statements.checks.map(k => `<li>${k.ok ? '✓' : k.warning ? '!' : '✗'} ${esc(k.id)}${k.date ? ` (${esc(k.date)})` : ''}: ${esc(k.detail)}${k.warning ? ` <span class="muted">(${esc(k.warning)})</span>` : ''}</li>`).join('')}
      <li>${c.health.price_rejected} price rows rejected; ${c.health.price_flags.length} flagged${c.health.price_flags.length ? ': ' + c.health.price_flags.slice(0, 5).map(f => `${esc(f.date)} ${esc(f.detail)}`).join('; ') : ''}</li>
      ${c.health.unavailable.map(u => `<li class="muted">${esc(u)}</li>`).join('')}</ul>`;
  // Parts 1 to 3 start open; the macro links start closed (Joshua, 2026-12-14).
  app.querySelectorAll('details[data-part]').forEach(d => { d.open = d.dataset.part !== 'macro'; d.addEventListener('toggle', () => d.open && redrawIn(d)); });
}

async function sector(id) {
  const s = await get(`data/sectors/${encodeURIComponent(id)}.json`);
  const r = s.rollups;
  const roll = (label, f) => card(label, f, f?.available ? `<div class="small muted">${f.members_used} of ${f.members_total} companies</div>` : '');
  app.innerHTML = `<h1>${esc(s.name)}</h1><p class="sub">Fama-French 12 group ${esc(s.ff)} (${esc(s.code)})${s.detail ? `: ${esc(s.detail)}` : ''} · ${esc(s.rule_version)}</p>
    <p class="small muted">SIC codes: ${s.sic_ranges.length ? esc(s.sic_ranges.map(r => r.map(n => String(n).padStart(4, '0')).join('-')).join(', ')) : 'every code outside groups 1 to 11'} ·
      source <a href="${esc(s.classification.url)}" target="_blank" rel="noopener">${esc(s.classification.publisher)}</a> (sha256 ${esc(s.classification.file_sha256.slice(0, 12))}) · macro links: ${esc(s.why)}</p>
    ${backdrop(s.macro)}
    <h2>Tracked companies</h2>
    ${s.companies.length ? `<div class="scroll"><table><thead><tr><th>Company</th><th>Price</th><th>Market cap</th><th>P/E (TTM)</th><th>Operating margin</th><th>1-year return</th></tr></thead><tbody>
      ${s.companies.map(c => `<tr><td><a href="#/company/${esc(c.ticker)}">${esc(c.ticker)}</a> <span class="muted">${esc(c.name)}</span></td><td>${val(c.price?.available ? {...c.price, value: c.price.close, unit: 'USD/shares'} : c.price)}</td><td>${val(c.market_cap)}</td><td>${val(c.pe_ttm)}</td><td>${val(c.operating_margin)}</td><td>${val(c.return_1y)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None yet. Look one up to add it.</p>'}
    <h2>S&amp;P 500 members in this sector</h2>${s.sp500?.available ? `<div class="grid">${card('Sector P/E (S&amp;P 500 members)', s.sp500, coverLine(s.sp500))}</div><p class="foot">VAL-3, SPY holdings of ${esc(s.sp500.holdings_as_of)}, prices of ${esc(s.sp500.price_date)}.</p>` : `<p class="muted">${esc(s.sp500?.reason ?? 'Not in this build')}</p>`}
    <h2>Rollups</h2>${r.available === false ? `<p class="muted">${esc(r.reason)}</p>` : `<div class="grid">${roll('Aggregate P/E', r.pe_aggregate)}${roll('Median P/E', r.pe_median)}${roll('Median EV / sales', r.ev_sales_median)}${roll('Median operating margin', r.operating_margin_median)}${roll('Median revenue growth', r.revenue_growth_median)}${roll('Median debt / equity', r.debt_to_equity_median)}${roll('Median 1-year return', r.return_1y_median)}</div>`}`;
}

// ---------- lookup ----------
let tickerList;
async function tickers() { tickerList ??= await get('data/tickers.json').catch(() => []); return tickerList; }
const q = document.getElementById('q'), dl = document.getElementById('tickers');
q.addEventListener('input', async () => {
  const s = q.value.trim().toUpperCase(); if (s.length < 1) return;
  const hits = (await tickers()).filter(([t, n]) => t.startsWith(s) || n.toUpperCase().includes(s)).slice(0, 12);
  dl.innerHTML = hits.map(([t, n]) => `<option value="${esc(t)}">${esc(n)}</option>`).join('');
});
document.getElementById('lookup').addEventListener('submit', async e => {
  e.preventDefault();
  const s = q.value.trim().toUpperCase().replace(/[./]/g, '-'); if (!s) return;
  const list = await tickers();
  const hit = list.find(([t]) => t === s) ?? list.find(([, n]) => n.toUpperCase().includes(s));
  location.hash = `#/company/${encodeURIComponent(hit ? hit[0] : s)}`;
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
      ${near.length ? `<p>Close matches: ${near.map(([x, n]) => `<a href="#/company/${esc(x)}">${esc(x)}</a> <span class="muted">${esc(n)}</span>`).join(' · ')}</p>` : ''}`;
    return;
  }
  app.innerHTML = `<h1>${esc(known?.[1] ?? t)} <span class="muted">${esc(t)}</span></h1>
    <p>Not researched yet. Gathering filings and prices on the server now; this takes about a minute. You can close this page or lock your phone: the research keeps going, and the company is here when you come back.</p>
    <p class="muted small" id="lk">Starting…</p><p id="lk-act"></p>`;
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
  facts.clear();
  const [, kind, id] = location.hash.split('/').map(decodeURIComponent);
  try {
    if (kind === 'company' && id) await company(id.toUpperCase());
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
get('data/index.json').then(ix => { renderStrip(ix.backdrop); document.getElementById('build').textContent = `Built ${ix.generated_at} · data cutoff ${ix.as_of.cutoff} · methods ${Object.values(ix.lineage.methods).join(', ')}`; }).catch(() => {});
route();
