// Company names for display: as the SEC files them, minus state and re-registration tags (/DE/, /NEW),
// and with all-capitals names in normal case. A name that already has small letters keeps its spelling.
export function tidy(name, ticker = '') {
  const s = String(name).replace(/\s*[/\\]\s*[A-Z]{2,3}\s*[/\\]?\s*$/, '');
  if (/[a-z]/.test(s)) return s;
  const word = (w, i) => /^LTD\b/.test(w) ? w.replace('LTD', 'Ltd')
    : i && /^(OF|AND|THE|FOR)$/.test(w) ? w.toLowerCase()
    : /[&\d]/.test(w) || !/[AEIOUY]/.test(w) || w.length > 1 && ticker.startsWith(w) ? w   // AT&T, TJX, KLA
    : w.toLowerCase().replace(/(^|-)[a-z]/g, m => m.toUpperCase());
  return s.split(' ').map(word).join(' ');
}
export const byName = (a, b) => tidy(a.name ?? a.ticker, a.ticker).localeCompare(tidy(b.name ?? b.ticker, b.ticker), 'en') || a.ticker.localeCompare(b.ticker);
// Sectors A to Z, with the catch-all group last.
export const bySector = (a, b) => (a.id === 'other') - (b.id === 'other') || a.name.localeCompare(b.name, 'en');
// Companies split by sector. One without a sector, or whose data failed to load, gets a group that says so.
export function sectorGroups(sectors, companies) {
  const failed = c => c.available === false;
  return [...[...sectors].sort(bySector).map(s => ({name: s.name, list: companies.filter(c => !failed(c) && c.sector?.id === s.id)})),
    {name: 'No sector', list: companies.filter(c => !failed(c) && !c.sector?.id)},
    {name: 'Not loaded', list: companies.filter(failed)}].filter(g => g.list.length);
}
