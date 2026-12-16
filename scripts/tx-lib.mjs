// TEMPORARY (taxonomy trial, stage 0): minimal XBRL linkbase readers. Remove before any pull request.
const attr = (tag, name) => { const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)); return m ? (m[1] ?? m[2]) : undefined; };
// "…/us-gaap-2026.xsd#us-gaap_Revenues" -> "us-gaap:Revenues"
export const conceptOf = href => {
  const frag = decodeURIComponent(href.split('#')[1] ?? '');
  const i = frag.indexOf('_');
  return i < 0 ? frag : `${frag.slice(0, i)}:${frag.slice(i + 1)}`;
};
// Arcs of one linkbase file: [{role, from, to, weight?, order?}] with concepts as "prefix:Name".
export function readArcs(xml, arcName) {
  const out = [];
  const linkRe = /<(?:\w+:)?(calculationLink|presentationLink|definitionLink)\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?\1>/g;
  for (const m of xml.matchAll(linkRe)) {
    const role = attr(m[2], 'xlink:role'), body = m[3], locs = {};
    for (const l of body.matchAll(/<(?:\w+:)?loc\b([^>]*)\/?>/g)) locs[attr(l[1], 'xlink:label')] = conceptOf(attr(l[1], 'xlink:href'));
    for (const a of body.matchAll(new RegExp(`<(?:\\w+:)?${arcName}\\b([^>]*)\\/?>`, 'g'))) {
      const from = locs[attr(a[1], 'xlink:from')], to = locs[attr(a[1], 'xlink:to')];
      if (!from || !to) continue;
      out.push({role, from, to, weight: attr(a[1], 'weight') ? Number(attr(a[1], 'weight')) : undefined, order: Number(attr(a[1], 'order') ?? 0), arcrole: attr(a[1], 'xlink:arcrole')});
    }
  }
  return out;
}
// Role definitions from an extension schema: {roleURI: "0000004 - Statement - CONSOLIDATED BALANCE SHEETS"}
export function readRoles(xsd) {
  const out = {};
  for (const m of xsd.matchAll(/<(?:\w+:)?roleType\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?roleType>/g)) {
    const d = (m[2].match(/<(?:\w+:)?definition>([\s\S]*?)<\/(?:\w+:)?definition>/) ?? [])[1];
    out[attr(m[1], 'roleURI')] = (d ?? '').trim();
  }
  return out;
}
// Non-dimensional facts of an instance: [{concept, context, start?, end, value}]
export function readInstance(xml) {
  const ctx = {};
  for (const m of xml.matchAll(/<(?:\w+:)?context\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:\w+:)?context>/g)) {
    if (/explicitMember|typedMember/.test(m[2])) continue;
    const g = t => (m[2].match(new RegExp(`<(?:\\w+:)?${t}>([^<]+)<`)) ?? [])[1];
    ctx[m[1]] = g('instant') ? {end: g('instant')} : {start: g('startDate'), end: g('endDate')};
  }
  const out = [];
  for (const m of xml.matchAll(/<([\w-]+):(\w+)\b([^>]*\bcontextRef=["']([^"']+)["'][^>]*)>([^<]*)</g)) {
    const c = ctx[m[4]];
    if (!c || !/unitRef=/.test(m[3])) continue;
    out.push({concept: `${m[1]}:${m[2]}`, ...c, value: Number(m[5])});
  }
  return out;
}
