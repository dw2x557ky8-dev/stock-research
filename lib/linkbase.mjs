// XBRL linkbase reading (FC-1): calculation arcs from a filing's _cal.xml (or linkbases embedded in its
// .xsd), statement roles from its FilingSummary.xml, and the US-GAAP taxonomy's calculation files.
// Plain text parsing of the few elements needed; no XML library.

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? (m[1] ?? m[2]) : undefined;
};

// "…/us-gaap-2026.xsd#us-gaap_Revenues" -> "us-gaap:Revenues" (the fragment is prefix_Name).
export function conceptOf(href) {
  const frag = decodeURIComponent(String(href ?? '').split('#')[1] ?? '');
  const i = frag.indexOf('_');
  return i < 0 ? frag : `${frag.slice(0, i)}:${frag.slice(i + 1)}`;
}

// Calculation arcs: [{role, from, to, weight}], concepts as "prefix:Name".
export function calculationArcs(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<(?:[\w-]+:)?calculationLink\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?calculationLink>/g)) {
    const role = attr(m[1], 'xlink:role'), locs = {};
    for (const l of m[2].matchAll(/<(?:[\w-]+:)?loc\b([^>]*?)\/?>/g)) locs[attr(l[1], 'xlink:label')] = conceptOf(attr(l[1], 'xlink:href'));
    for (const a of m[2].matchAll(/<(?:[\w-]+:)?calculationArc\b([^>]*?)\/?>/g)) {
      const from = locs[attr(a[1], 'xlink:from')], to = locs[attr(a[1], 'xlink:to')], weight = Number(attr(a[1], 'weight'));
      if (from && to && (weight === 1 || weight === -1)) out.push({role, from, to, weight});
    }
  }
  return out;
}

// Statement roles from FilingSummary.xml, in the filing's order: [{role, name}]. SEC's renderer files
// the face statements under "Statements"; an older filing can leave one "Uncategorized" (TJX's FY2021
// income statement), so an uncategorized report named like a statement counts too. Parenthetical
// reports (share counts, par values) are left out.
export function statementRoles(filingSummary) {
  const out = [];
  for (const r of String(filingSummary).matchAll(/<Report\b[\s\S]*?<\/Report>/g)) {
    const g = t => (r[0].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) ?? [])[1]?.trim() ?? '';
    const cat = g('MenuCategory'), name = g('ShortName'), role = g('Role');
    if (!role || /parenthetical/i.test(name)) continue;
    if (cat === 'Statements' || (cat === 'Uncategorized' && /statements? of|balance sheets?/i.test(name))) out.push({role, name});
  }
  return out;
}
