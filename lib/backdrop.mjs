// Macro backdrop panel data (docs/ARCHITECTURE.md section 7). Everything here is copied from the
// dashboard's snapshot as it is: labels, tones and values are the dashboard's, never re-derived.
const BUSINESS_DAY_MS = 864e5;

// Whole business days (Mon-Fri) between two instants.
export function businessDaysBetween(from, to) {
  let days = 0;
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const end = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  while (d.getTime() < end) { d.setTime(d.getTime() + BUSINESS_DAY_MS); const w = d.getUTCDay(); if (w !== 0 && w !== 6) days++; }
  return days;
}

// macro: the result of loadMacroSnapshot / loadMacroSnapshotFile.
// sector: an entry of config/sectors.json, or undefined for pages without a sector.
export function macroBackdrop(macro, {sector, outlookModules = {}, now = new Date(), staleAfter = 3} = {}) {
  if (!macro?.available) return {available: false, reason: macro?.reason ?? 'No macro snapshot loaded'};
  const s = macro.snapshot;
  const age = businessDaysBetween(new Date(s.generated_at), now);
  const wanted = sector?.modules ?? [];
  const byId = new Map(s.modules.map(m => [m.id, m]));
  const modules = wanted.map(id => {
    const m = byId.get(id);
    if (!m) return {id, available: false, reason: 'This module is not in the macro snapshot'};
    if (!m.available) return {id, name: m.name, available: false, reason: m.reason ?? 'Unavailable in the macro snapshot'};
    return {id, name: m.name, available: true, measure: m.measure, status: m.status, direction: m.direction};
  });
  const related = new Set(wanted);
  const outlook = s.outlook.map(o => ({...o, module: outlookModules[o.cell?.[0]], related: related.has(outlookModules[o.cell?.[0]])}));
  return {
    available: true,
    as_of: s.as_of,
    generated_at: s.generated_at,
    provenance: macro.provenance,
    ...(age > staleAfter ? {stale: {business_days: age, reason: `The macro snapshot is ${age} business days old`}} : {}),
    headlines: {
      recession_risk: s.summary?.recession_risk ?? {available: false, reason: 'Not in the macro snapshot'},
      nominal_spending: s.summary?.nominal_spending ?? {available: false, reason: 'Not in the macro snapshot'},
    },
    ...(sector ? {sector: {id: sector.id, name: sector.name, why: sector.why, rule_version: sector.version}} : {}),
    modules,
    outlook,
    // Every dashboard headline, in the dashboard's order, for the ticker strip at the top of each page.
    strip: s.modules.map(m => m.available
      ? {id: m.id, name: m.name, available: true, label: m.status.label, tone: m.status.tone, move: m.direction?.move, direction: m.direction?.label, rule_version: m.measure?.rule_version}
      : {id: m.id, name: m.name, available: false, reason: m.reason ?? 'Unavailable in the macro snapshot'}),
  };
}

// One snapshot series by id, with the ids that let a page cite it (series id + observation id).
export function macroSeries(macro, id) {
  const x = macro?.available ? macro.snapshot.series.find(s => s.id === id) : undefined;
  if (!x) return {id, available: false, reason: macro?.available ? 'Series not in the macro snapshot' : (macro?.reason ?? 'No macro snapshot loaded')};
  if (!x.available || typeof x.value !== 'number') return {id, available: false, reason: 'Unavailable in the macro snapshot'};
  return {id, available: true, name: x.name, unit: x.unit, value: x.value, reference: x.reference,
    source: {publisher: 'macro-dashboard', kind: 'macro-snapshot', series: x.id, observation_id: x.observation_id,
      snapshot_id: macro.provenance.snapshot_id, snapshot_sha256: macro.provenance.sha256}};
}
