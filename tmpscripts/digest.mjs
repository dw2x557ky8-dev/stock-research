// Temporary: print dates and unavailable reasons in a built company page (no prices).
import fs from 'node:fs';
const c = JSON.parse(fs.readFileSync(process.argv[2]));
console.log('TOP KEYS', Object.keys(c).join(' '));
const out = [];
const walk = (o, p, d = 0) => {
  if (!o || typeof o !== 'object' || d > 9) return;
  if (Array.isArray(o)) {
    const ends = o.map(x => x?.period?.end ?? (Array.isArray(x) ? x[0] : x?.date)).filter(x => typeof x === 'string');
    if (ends.length) out.push(`${p}[${o.length}] ${ends[0]} .. ${ends.at(-1)} | NA: ${o.filter(x => x?.available === false).map(x => x.period?.end).join(',')}`);
    o.slice(-2).forEach((x, i) => walk(x, `${p}[-${2 - i}]`, d + 1));
    return;
  }
  if (o.available === false) { out.push(`${p} NA: ${o.reason}`); return; }
  for (const [k, v] of Object.entries(o)) if (!['inputs', 'source', 'superseded', 'calculation', 'quarters', 'rows'].includes(k)) walk(v, `${p}.${k}`, d + 1);
};
walk(c, c.ticker);
console.log(out.filter(l => !l.includes('.price.')).join('\n'));
