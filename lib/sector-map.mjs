// Sector map SM-2 (docs/ARCHITECTURE.md section 6): the Fama-French 12 industries, read from Ken
// French's published SIC file as it is. The file is checked against its recorded sha256 and parsed
// strictly; any surprise stops the build rather than guessing a sector.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HEADER = /^\s*(\d{1,2}) (\w+)\s+(.+?)\s*$/;
const RANGE = /^\s+(\d{4})-(\d{4})\s*$/;

// Siccodes12.txt -> [{ff, code, name, detail, ranges: [[from, to]]}], in file order.
export function parseFf12(text) {
  text = String(text);
  const groups = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    let m;
    if ((m = raw.match(RANGE))) {
      if (!groups.length) throw new Error(`Fama-French file line ${i + 1}: SIC range before any group`);
      const from = Number(m[1]), to = Number(m[2]);
      if (from > to) throw new Error(`Fama-French file line ${i + 1}: range ${m[1]}-${m[2]} runs backwards`);
      groups.at(-1).ranges.push([from, to]);
    } else if ((m = raw.match(HEADER))) {
      const [name, detail] = m[3].split(/\s+--\s+/);
      groups.push({ff: Number(m[1]), code: m[2], name: name.trim(), ...(detail ? {detail: detail.trim()} : {}), ranges: []});
    } else throw new Error(`Fama-French file line ${i + 1} is not a group or a SIC range: ${JSON.stringify(raw)}`);
  }
  if (groups.length !== 12 || groups.some((g, i) => g.ff !== i + 1)) throw new Error(`Fama-French file must list groups 1 to 12 in order; found ${groups.map(g => g.ff).join(',')}`);
  if (groups[11].ranges.length) throw new Error('Fama-French group 12 (Other) was expected to list no ranges');
  if (groups.slice(0, 11).some(g => !g.ranges.length)) throw new Error('Every Fama-French group from 1 to 11 must list SIC ranges');
  const all = groups.flatMap(g => g.ranges.map(r => [...r, g.code])).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < all.length; i++)
    if (all[i][0] <= all[i - 1][1]) throw new Error(`Fama-French SIC ranges overlap: ${all[i - 1].join('-')} and ${all[i].join('-')}`);
  return groups;
}

// config: config/sectors.json. text: the classification file's contents.
export function buildSectorMap(config, text) {
  const c = config.classification;
  const sha = crypto.createHash('sha256').update(text).digest('hex');
  if (sha !== c.file_sha256) throw new Error(`${c.file} sha256 ${sha} does not match the recorded ${c.file_sha256}`);
  const groups = parseFf12(text);
  const codes = groups.map(g => g.code), linked = Object.keys(config.links ?? {});
  const missing = codes.filter(k => !linked.includes(k)), extra = linked.filter(k => !codes.includes(k));
  if (missing.length || extra.length) throw new Error(`Sector links must name exactly the Fama-French groups (missing: ${missing.join(',') || 'none'}; unknown: ${extra.join(',') || 'none'})`);
  return {
    version: config.version,
    classification: {...c, file_sha256: sha},
    outlook_modules: config.outlook_modules,
    sectors: groups.map(g => ({id: g.code.toLowerCase(), ...g, ...config.links[g.code]})),
  };
}

export function loadSectorMap(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config/sectors.json'), 'utf8'));
  return buildSectorMap(config, fs.readFileSync(path.join(root, config.classification.file)));
}

// SIC code as filed -> Fama-French 12 group. Never overridden.
export function sectorOf(profile, map) {
  const sic = profile?.sic;
  if (!Number.isInteger(sic) || sic < 0 || sic > 9999) return {available: false, reason: sic == null ? 'No SIC code on file with the SEC' : `SIC code ${JSON.stringify(sic)} is not a 4-digit code`};
  const hit = map.sectors.find(s => s.ranges.some(([from, to]) => sic >= from && sic <= to));
  const g = hit ?? map.sectors.find(s => s.ff === 12);
  return {id: g.id, ff: g.ff, code: g.code, name: g.name, sic, sic_description: profile.sic_description,
    basis: hit ? `SIC ${sic} is in Fama-French group ${g.ff} (${g.code}), range ${hit.ranges.find(([a, b]) => sic >= a && sic <= b).map(n => String(n).padStart(4, '0')).join('-')}`
      : `SIC ${sic} is outside groups 1 to 11, so it falls in group 12 (Other)`,
    source: {publisher: map.classification.publisher, url: map.classification.url, file_sha256: map.classification.file_sha256, sic_source: profile.source},
    rule_version: map.version};
}
