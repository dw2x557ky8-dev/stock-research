// TEMPORARY (taxonomy trial): US-GAAP calculation tree, parent -> children with weights. Remove before any PR.
import fs from 'node:fs';
import path from 'node:path';
import {readArcs} from './tx-lib.mjs';
export function loadTaxonomy(dir) {
  const files = [];
  const walk = d => { for (const e of fs.readdirSync(d, {withFileTypes: true})) e.isDirectory() ? walk(path.join(d, e.name)) : /-cal-\d{4}\.xml$/.test(e.name) && files.push(path.join(d, e.name)); };
  walk(dir);
  const children = new Map(), parents = new Map();
  for (const f of files) for (const a of readArcs(fs.readFileSync(f, 'utf8'), 'calculationArc')) {
    const k = `${a.to}|${a.weight}`;
    if (!children.has(a.from)) children.set(a.from, new Map());
    children.get(a.from).set(a.to, a.weight);
    if (!parents.has(a.to)) parents.set(a.to, new Map());
    parents.get(a.to).set(a.from, a.weight);
  }
  return {files: files.length, children, parents};
}
// Descendants reached only through +1 arcs: the parts that add up into an anchor.
export function positiveDescendants(tax, anchor, maxDepth = 6) {
  const out = new Map(), q = [[anchor, [anchor], 0]];
  while (q.length) {
    const [c, p, d] = q.shift();
    if (d >= maxDepth) continue;
    for (const [ch, w] of tax.children.get(c) ?? []) if (w === 1 && !out.has(ch) && ch !== anchor) { out.set(ch, [...p, ch]); q.push([ch, [...p, ch], d + 1]); }
  }
  return out;
}
