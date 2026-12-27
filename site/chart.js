// Chart framework for the research pages: time-series line charts with optional dashed series and
// a shaded band, range tabs and a crosshair tooltip; plus
// sparklines for table rows. Plain SVG, no dependencies.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
let seq = 0;

// spec: {label, series: [{name, color?, dash?, points: [[isoDate, value]]}], band?: {name, points: [[isoDate, lo, hi]]},
//        ranges?: [{id, label, years?}] (years omitted = all), range?: default id, format?: v => text,
//        yCap?: top of the axis (higher values run off the top, the tooltip still shows them),
//        xEnd?: isoDate the axis runs to}; a series' gapDays breaks its line where points are further apart
// Returns HTML; the chart draws itself once the HTML is in the page.
export function lineChart(spec) {
  const has = spec.series.some(s => s.points.length);
  if (!has) return `<p>${esc(spec.empty ?? 'No data for this chart.')}</p>`;
  const id = `ch${++seq}`;
  const ranges = spec.ranges ?? [];
  const range = spec.range ?? ranges.at(-1)?.id;
  setTimeout(() => draw(id, spec, range));
  const legend = spec.series.length + (spec.band ? 1 : 0) > 1
    ? `<div class="legend">${spec.series.map((s, i) => `<span><i class="${s.dash ? 'dash' : ''}" style="border-color:${s.color ?? `var(--series-${i + 1})`}"></i>${esc(s.name)}</span>`).join('')}${spec.band ? `<span><i style="border-top:8px solid var(--band)"></i>${esc(spec.band.name)}</span>` : ''}</div>` : '';
  const tabs = ranges.length > 1 ? `<div class="tabs" id="${id}-r" role="group" aria-label="Chart range">${ranges.map(r => `<button type="button" data-r="${esc(r.id)}" aria-pressed="${r.id === range}">${esc(r.label)}</button>`).join('')}</div>` : '';
  return `<div class="plot">${legend}<div class="chart" id="${id}"><svg role="img" aria-label="${esc(spec.label)}"></svg><div class="tip"></div></div>${tabs}</div>`;
}

// Redraw the charts inside an element that was hidden when they were first drawn (a closed part).
export function redrawIn(el) { el.querySelectorAll('.chart').forEach(b => b._spec && draw(b.id, b._spec, b._range)); }

const yearsBack = (iso, years) => { const d = new Date(iso); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };

function draw(id, spec, range) {
  const box = document.getElementById(id); if (!box) return;
  box._spec = spec; box._range = range;
  const tabs = document.getElementById(`${id}-r`);
  if (tabs) tabs.onclick = e => { const b = e.target.closest('button'); if (!b) return; tabs.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(id, spec, b.dataset.r); };
  const last = spec.series.flatMap(s => s.points.length ? [s.points.at(-1)[0]] : []).sort().at(-1);
  const r = (spec.ranges ?? []).find(x => x.id === range);
  const from = r?.years ? yearsBack(last, r.years) : '';
  const series = spec.series.map((s, i) => ({...s, color: s.color ?? `var(--series-${i + 1})`, pts: s.points.filter(p => p[0] >= from)}));
  const band = spec.band ? spec.band.points.filter(p => p[0] >= from) : [];
  const fmt = spec.format ?? (v => v.toLocaleString('en-US', {maximumFractionDigits: 2}));
  const svg = box.querySelector('svg'), tip = box.querySelector('.tip');
  const W = box.clientWidth || 800, H = 280, L = 0, T = 12, B = 30;
  const all = [...series.flatMap(s => s.pts.map(p => p[1])), ...band.flatMap(p => [p[1], p[2]])];
  const dates = [...series.flatMap(s => s.pts.map(p => p[0])), ...band.map(p => p[0]), ...(spec.xEnd ? [spec.xEnd] : [])].sort();
  if (!dates.length) { svg.innerHTML = ''; return; }
  const x0 = Date.parse(dates[0]), x1 = Date.parse(dates.at(-1));
  const lo = Math.min(...all), hi = Math.min(Math.max(...all), spec.yCap ?? Infinity), pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.05 || 1;
  const ticks = [...Array(4)].map((_, i) => lo - pad + (hi - lo + 2 * pad) * (i + 0.5) / 4);
  // Room on the right for the widest tick label (12px digits are about 7px a character).
  const R = Math.max(40, Math.ceil(Math.max(...ticks.map(v => String(fmt(v)).length)) * 7) + 10);
  const X = d => L + (Date.parse(d) - x0) / Math.max(x1 - x0, 1) * (W - L - R);
  const Y = v => T + (1 - (v - lo + pad) / (hi - lo + 2 * pad)) * (H - T - B);
  const path = (pts, gapDays = Infinity) => pts.map((p, i) => `${i && Date.parse(p[0]) - Date.parse(pts[i - 1][0]) <= gapDays * 864e5 ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const clip = `${id}-clip`;
  svg.innerHTML = `<clipPath id="${clip}"><rect x="0" y="${T}" width="${W - R}" height="${H - T - B}"/></clipPath>` + ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--grid)"/><text x="${W - R + 6}" y="${Y(v) + 4}">${esc(fmt(v))}</text>`).join('')
    + monthAxis(dates[0], dates.at(-1), X, H - B, W - L - R)
    + (band.length ? `<path d="${band.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[2]).toFixed(1)}`).join('')}${[...band].reverse().map(p => `L${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('')}Z" fill="var(--band)"/>` : '')
    + series.map(s => s.pts.length ? `<path clip-path="url(#${clip})" d="${path(s.pts, s.gapDays)}" fill="none" stroke="${s.color}" stroke-width="${s.dash ? 1.5 : 2}" ${s.dash ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round"/>` : '').join('')
    + `<line class="xh" y1="${T}" y2="${H - B}" stroke="var(--text-2)" stroke-width="1" visibility="hidden"/>`
    + series.map((s, i) => `<circle class="dot" data-s="${i}" r="3.5" fill="${s.color}" stroke="var(--bg)" stroke-width="2" visibility="hidden"/>`).join('')
    + `<rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/>`;
  const xh = svg.querySelector('.xh'), dots = [...svg.querySelectorAll('.dot')];
  const base = series.find(s => s.pts.length).pts;
  const near = (pts, d) => { let best, bd = Infinity; for (const p of pts) { const k = Math.abs(Date.parse(p[0]) - Date.parse(d)); if (k < bd) { bd = k; best = p; } } return bd <= 8 * 864e5 ? best : undefined; };
  svg.onpointermove = e => {
    const rect = svg.getBoundingClientRect(), px = (e.clientX - rect.left) * W / rect.width;
    let p = base[0], bd = Infinity; for (const q of base) { const k = Math.abs(X(q[0]) - px); if (k < bd) { bd = k; p = q; } }
    const cx = X(p[0]);
    xh.setAttribute('x1', cx); xh.setAttribute('x2', cx); xh.setAttribute('visibility', 'visible');
    const lines = [new Date(`${p[0]}T12:00:00Z`).toLocaleDateString('en-US', {timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric'})];
    series.forEach((s, i) => { const q = s === series.find(x => x.pts === base) ? p : near(s.pts, p[0]); const dot = dots[i];
      if (q) { dot.setAttribute('cx', X(q[0])); dot.setAttribute('cy', Math.max(T, Y(q[1]))); dot.setAttribute('visibility', 'visible'); lines.push(`${esc(s.name)} ${esc(fmt(q[1]))}`); }
      else dot.setAttribute('visibility', 'hidden'); });
    const b = band.length ? near(band, p[0]) : undefined;
    if (b) lines.push(`${esc(spec.band.name)} ${esc(fmt(b[1]))} to ${esc(fmt(b[2]))}`);
    tip.style.display = 'block'; tip.innerHTML = lines.join('<br>');
    // Keep the tooltip inside the chart: right of the cursor when it fits, else left of it, never
    // past either edge (a tooltip past the edge widened the page on phones).
    const px2 = cx * rect.width / W, tw = tip.offsetWidth;
    const left = px2 + 10 + tw <= rect.width ? px2 + 10 : px2 - 10 - tw;
    tip.style.left = `${Math.max(0, Math.min(left, rect.width - tw))}px`; tip.style.top = '8px';
  };
  svg.onpointerleave = () => { tip.style.display = 'none'; xh.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// X axis: a tick at the start of every month, longer at each January. Labels: month names when
// the range is short enough to fit them, otherwise years (thinned to fit).
function monthAxis(first, last, X, y, width) {
  const ticks = [];
  for (let d = new Date(`${first.slice(0, 7)}-01T00:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCMonth(d.getUTCMonth() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    if (iso >= first) ticks.push({iso, m: d.getUTCMonth(), y: d.getUTCFullYear()});
  }
  const perLabel = 44;                                    // px a label needs
  const monthEvery = [1, 2, 3, 6].find(k => ticks.length / k * perLabel <= width);
  const years = ticks.filter(t => t.m === 0), yearEvery = Math.max(1, Math.ceil(years.length * perLabel / width));
  const marks = ticks.map(t => `<line x1="${X(t.iso)}" x2="${X(t.iso)}" y1="${y}" y2="${y + (t.m === 0 ? 7 : 4)}" stroke="var(--text-2)" stroke-width="1"/>`).join('');
  // Labels near the left edge start at their tick instead of centring on it, so they aren't cut off.
  const label = (t, text, bold) => { const x = X(t.iso); return `<text x="${x}" y="${y + 18}" text-anchor="${x < X(first) + 18 ? 'start' : 'middle'}"${bold ? ' font-weight="700"' : ''}>${text}</text>`; };
  const labels = monthEvery
    ? ticks.filter(t => t.m % monthEvery === 0).map(t => label(t, t.m === 0 ? t.y : MONTHS[t.m], t.m === 0)).join('')
    : years.filter((t, i) => i % yearEvery === 0).map(t => label(t, t.y)).join('');
  return `<line x1="${X(first)}" x2="${X(last)}" y1="${y}" y2="${y}" stroke="var(--rule)"/>${marks}${labels}`;
}

// A small trend line for a table row. values: numbers in time order (at least 2).
export function sparkline(values, {label = 'trend', format} = {}) {
  const v = values.filter(x => typeof x === 'number' && Number.isFinite(x));
  if (v.length < 2) return '';
  const W = 100, H = 30, lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const y = x => (2 + (1 - (x - lo) / span) * (H - 4)).toFixed(1);
  // Missing periods leave a gap rather than joining their neighbours.
  let d = '', pen = false;
  values.forEach((x, i) => {
    if (typeof x !== 'number' || !Number.isFinite(x)) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${(1 + i / (values.length - 1) * (W - 2)).toFixed(1)},${y(x)}`; pen = true;
  });
  // A minimal y axis: the high and low values at the top and bottom edge (so the size of the move
  // reads, not only its direction), guide lines at both, and a zero line when the range crosses it.
  const guides = `<path d="M0,2H${W}M0,${H - 2}H${W}" stroke="var(--grid)" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
    (lo < 0 && hi > 0 ? `<path d="M0,${y(0)}H${W}" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>` : '');
  const svg = `<svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}${format ? `, from ${esc(format(lo))} to ${esc(format(hi))}` : ''}">${guides}<path d="${d}" fill="none" stroke="var(--series-1)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
  return format ? `<span class="spark-wrap"><span class="spark-y" aria-hidden="true"><i>${esc(format(hi))}</i><i>${esc(format(lo))}</i></span>${svg}</span>` : svg;
}
