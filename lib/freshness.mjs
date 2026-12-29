// Freshness check (FR-1): a line that stops updating while the company keeps filing newer reports.
// Companies sometimes move a figure to a different XBRL tag (Lockheed's 2026 10-Qs tag D&A only as
// DepreciationAmortizationAndAccretionNet; Jacobs has tagged revenue as
// RevenueFromContractWithCustomerIncludingAssessedTax since 2018). The concept map then has
// nothing new for that line, and the figure goes blank as "too old". This check says so on the page
// and in the build log, and lists the tags in the filings that look like the same figure under a new
// name, so the concept map can be extended. It never uses a candidate tag's values itself.
import {conceptValues, periodType, MAX_AGE_DAYS} from './facts.mjs';
import fs from 'node:fs';
import {loadTaxonomy} from './filing-calc.mjs';

export const METHOD = 'FR-1';
const DAY = 864e5;
const NOT_PERIOD_LINES = ['shares_outstanding'];   // the cover-page date falls after the period end
const MAX_CANDIDATES = 3;
const MIN_MATCHES = 2;

// The latest period end the company has filed for any line (its filings are current up to here).
export function filedThrough(lines) {
  let end;
  for (const [k, l] of Object.entries(lines)) {
    if (NOT_PERIOD_LINES.includes(k)) continue;
    const last = l.series.filter(f => f.available).at(-1)?.period.end;
    if (last && (!end || last > end)) end = last;
  }
  return end;
}

// Tags not in the line's concept list that (a) carry exactly the line's own filed, nonzero value for at
// least two of the same periods and (b) have values for later periods. Latest first.
export function candidateConcepts(companyFacts, line, spec, series, cutoff, mapped = new Set(spec.concepts)) {
  const own = series.filter(f => f.available && f.source?.concept);
  if (!own.length) return [];
  const known = new Map(own.map(f => [`${f.period.start ?? ''}|${f.period.end}`, f.value]));
  const lastEnd = own.at(-1).period.end;
  const out = [];
  for (const [ns, concepts] of Object.entries(companyFacts?.facts ?? {})) {
    for (const name of Object.keys(concepts)) {
      const concept = `${ns}:${name}`;
      if (mapped.has(concept)) continue;   // already read for this or another line
      const rows = conceptValues(companyFacts, concept, spec.unit, cutoff)
        .filter(r => spec.kind === 'instant' ? !r.start : r.start && periodType(r.start, r.end));
      // Two or more periods with the same nonzero value: one match can be a coincidence.
      const same = [...new Set(rows.filter(r => r.val !== 0 && known.get(`${r.start ?? ''}|${r.end}`) === r.val).map(r => `${r.start ?? ''}|${r.end}`))];
      if (same.length < MIN_MATCHES) continue;
      const latest = rows.reduce((a, r) => (r.end > a ? r.end : a), '');
      if (latest > lastEnd) out.push({concept, same_values: same.length, latest});
    }
  }
  return out.sort((a, b) => b.latest.localeCompare(a.latest) || a.concept.localeCompare(b.concept)).slice(0, MAX_CANDIDATES);
}

// Taxonomy suggestions: tags the US-GAAP taxonomy lists as a direct part of one of the line's approved
// tags, with nonzero values after the line stops. Only a lead for review: the taxonomy lists several
// breakdowns of a total side by side, so a part is often not the company's whole figure.
let taxonomy;
export function taxonomyCandidates(companyFacts, spec, lastEnd, cutoff, mapped = new Set(spec.concepts), tax = (taxonomy ??= loadTaxonomy())) {
  const parts = new Map();
  for (const a of spec.concepts) for (const [c, w] of Object.entries(tax.children[a] ?? {})) if (w === 1 && !mapped.has(c) && !parts.has(c)) parts.set(c, a);
  const out = [];
  for (const [concept, parent] of parts) {
    const rows = conceptValues(companyFacts, concept, spec.unit, cutoff)
      .filter(r => r.val !== 0 && r.end > lastEnd && (spec.kind === 'instant' ? !r.start : r.start && periodType(r.start, r.end)));
    if (rows.length) out.push({concept, part_of: parent, latest: rows.reduce((a, r) => (r.end > a ? r.end : a), '')});
  }
  return out.sort((a, b) => b.latest.localeCompare(a.latest) || a.concept.localeCompare(b.concept)).slice(0, MAX_CANDIDATES);
}

// True when the line's values in the two years up to its last one are at least 330 days apart.
export function annualOnly(series) {
  const ends = [...new Set(series.filter(f => f.available).map(f => f.period.end))].sort();
  const last = ends.at(-1), recent = ends.filter(e => Date.parse(e) > Date.parse(last) - 2 * 365.25 * DAY);
  return recent.every((e, i) => i === 0 || Date.parse(e) - Date.parse(recent[i - 1]) >= 330 * DAY);
}

// Suggestions Joshua reviewed and rejected (config/reviewed-tags.json), by company and line.
let reviewed;
export function loadReviewed(file = new URL('../config/reviewed-tags.json', import.meta.url)) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
const rejectedFor = (rev, cik, line) => new Set(rev.rejected.filter(r => Number(r.cik) === Number(cik) && r.line === line).flatMap(r => r.concepts));

// Adds one check per line that is blank as too old while the company's filings are current, and
// extends that line's blank reason so the page explains it. Mutates lines; returns the checks.
export function freshnessChecks(companyFacts, fm, lines, cutoff, rev = (reviewed ??= loadReviewed())) {
  const through = filedThrough(lines);
  if (!through || (cutoff && Date.parse(through) < Date.parse(cutoff) - MAX_AGE_DAYS * DAY)) return [];   // the whole company is behind, not one line
  const checks = [], mapped = new Set(Object.values(fm.lines).flatMap(s => [...s.concepts, ...Object.values(s.add_to ?? {}).flat(), ...(s.fiscal_year_concepts ?? [])]));
  for (const [line, spec] of Object.entries(fm.lines)) {
    const l = lines[line], head = spec.kind === 'duration' ? 'ttm' : 'latest';
    const last = l?.series.filter(f => f.available).at(-1);
    if (!last || l[head]?.available !== false || last.period.end >= through) continue;
    // A line that stops for an ordinary reason (preferred stock redeemed) opts out with freshness: false.
    if (spec.freshness === false) continue;
    // Newer periods are filed but withheld on purpose (FM-14: only part of the line is filed).
    if (l.series.some(f => f.withheld && f.period.end > last.period.end)) continue;
    // A backup line (debt_total) is not used while a line it backs up is current.
    if ((spec.backup_for ?? []).some(b => lines[b]?.latest?.available || lines[b]?.ttm?.available)) continue;
    const candidates = candidateConcepts(companyFacts, line, spec, l.series, cutoff, mapped).map(c => ({...c, why: 'same values'}));
    for (const c of taxonomyCandidates(companyFacts, spec, last.period.end, cutoff, mapped))
      if (!candidates.some(x => x.concept === c.concept)) candidates.push({...c, why: `US-GAAP lists it as a part of ${c.part_of}`});
    // Suggestions already reviewed and rejected are dropped, so they are not raised again.
    const rejected = rejectedFor(rev, companyFacts?.cik, line), dropped = candidates.filter(c => rejected.has(c.concept)).map(c => c.concept);
    if (dropped.length) candidates.splice(0, candidates.length, ...candidates.filter(c => !rejected.has(c.concept)));
    // Filed only once a year (some balance sheet items are only in the 10-K): normal, unless the
    // figure turns up under another tag.
    if (!candidates.length && annualOnly(l.series)) continue;
    const same = candidates.filter(c => c.why === 'same values'), parts = candidates.filter(c => c.why !== 'same values');
    const hint = same.length
      ? `the filings carry the same figure under a tag this app does not read yet: ${same.map(c => `${c.concept} (through ${c.latest})`).join(', ')}${parts.length ? `; tags the accounting standard lists as parts of it: ${parts.map(c => c.concept).join(', ')}` : ''}`
      : parts.length ? `no other tag repeats its last values; tags the accounting standard lists as parts of it, not yet checked against the filings: ${parts.map(c => `${c.concept} (through ${c.latest})`).join(', ')}`
      : dropped.length ? `the tags suggested for it (${dropped.join(', ')}) were reviewed and are a different figure, so it stays blank`
      : 'no other tag in the filings repeats its last values, so the company may have stopped reporting it';
    l[head] = {...l[head], reason: `${l[head].reason}. The company has filed reports through ${through}, but this figure stops at ${last.period.end}: ${hint}`, stopped: {at: last.period.end, filed_through: through, candidates}};
    checks.push({id: `fresh:${line}`, ok: false, date: last.period.end, method: METHOD, candidates,
      detail: `${line} stops at ${last.period.end}; filings run through ${through}`,
      warning: same.length ? `likely a new tag: ${same.map(c => c.concept).join(', ')}${parts.length ? `; taxonomy suggestions: ${parts.map(c => c.concept).join(', ')}` : ''}`
        : parts.length ? `taxonomy suggestions to check against the filings: ${parts.map(c => `${c.concept} (part of ${c.part_of})`).join(', ')}`
        : dropped.length ? `suggestions reviewed and rejected: ${dropped.join(', ')}` : 'possibly no longer reported',
      ...(dropped.length ? {rejected: dropped} : {})});
  }
  return checks;
}
