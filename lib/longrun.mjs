// Long-run nominal GDP growth from CBO's published long-term economic projections (vendored in
// config/cbo/, sha256-checked). The rate for a build is the compound annual growth of CBO's
// projected nominal GDP from the year the 10-year stage ends to CBO's last projected year.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function longRunRate(rows, {fromYear}) {
  const level = new Map(rows.filter(r => r.variable === 'nominal_gdp_level').map(r => [Number(r.date), Number(r.value)]));
  const last = Math.max(...level.keys());
  if (!level.has(fromYear) || !(last > fromYear)) return {available: false, reason: `CBO's projection does not cover ${fromYear} to a later year`};
  const value = (Math.pow(level.get(last) / level.get(fromYear), 1 / (last - fromYear)) - 1) * 100;
  return {available: true, value: Number(value.toFixed(2)), unit: 'percent a year', period: {start: String(fromYear), end: String(last)},
    inputs: [{name: `CBO nominal GDP ${fromYear} (trillions of dollars)`, value: level.get(fromYear)}, {name: `CBO nominal GDP ${last} (trillions of dollars)`, value: level.get(last)}]};
}

export function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])));
}

// cfg: config/val4.json long_run block. year: the build year.
export function loadLongRun(root, cfg, year) {
  const file = path.join(root, cfg.file);
  const bytes = fs.readFileSync(file);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== cfg.sha256) throw Error(`${cfg.file} does not match its recorded sha256; refusing to use it`);
  const r = longRunRate(parseCsv(bytes.toString('utf8')), {fromYear: year + cfg.stage_years});
  return r.available ? {...r, name: 'Long-run nominal GDP growth (CBO)', calculation: {formula: `compound annual growth of CBO projected nominal GDP, ${r.period.start} to ${r.period.end}`, method: 'VAL-4.1'},
    source: {publisher: 'CBO', kind: 'long-term economic projections', vintage: cfg.vintage, url: cfg.url, canonical: cfg.canonical, sha256: sha}} : r;
}
