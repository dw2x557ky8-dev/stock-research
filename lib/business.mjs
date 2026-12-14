// Part 2 stage 1 (DESC-1): the company's own description, quoted from Item 1 ("Business") of its
// latest 10-K. No AI and no editing: the first paragraphs are quoted as filed, with the filing.

export const METHOD = 'DESC-1';
export const MAX_WORDS = 350;   // quote whole paragraphs until about this many words
const MIN_PARAGRAPH_WORDS = 12; // shorter blocks are headings, page headers or page numbers

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', reg: '®', trade: '™', copy: '©', bull: '•', hellip: '…'};
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  : ENTITIES[e.toLowerCase()] ?? m);

// Filing HTML -> text blocks, one per paragraph, table row, list item or heading.
export function htmlToBlocks(html) {
  const text = String(html)
    .replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, '')                  // inline XBRL facts block (hidden)
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|td|th)>/gi, m => /td|th/i.test(m) ? ' ' : '\n')
    .replace(/<[^>]+>/g, '');
  return decode(text).split('\n').map(l => l.replace(/[\s ​]+/g, ' ').trim()).filter(Boolean);
}

const words = s => s.split(/\s+/).filter(Boolean).length;
const ITEM1 = /^items?\s*1\s*(?:and\s*2\s*)?[.:\-–—]?\s*(?:business|business and properties)\b/i;
const NEXT_ITEM = /^item\s*(1\s*a|2|3)\b/i;

// Item 1 of a 10-K: the heading match with the most text before the next item (the table of
// contents lists the same headings with nothing between them). Paragraphs about forward-looking
// statements are skipped.
export function extractItem1(input, {maxWords = MAX_WORDS} = {}) {
  // A heading split over two blocks ("Item 1." then "Business") is joined first.
  const blocks = [];
  for (let i = 0; i < input.length; i++) {
    if (/^items?\s*1\s*[.:]?$/i.test(input[i]) && /^business\b/i.test(input[i + 1] ?? '')) { blocks.push(`${input[i]} ${input[i + 1]}`); i++; }
    else blocks.push(input[i]);
  }
  const starts = blocks.map((b, i) => ITEM1.test(b) ? i : -1).filter(i => i >= 0);
  if (!starts.length) return {available: false, reason: 'No "Item 1. Business" heading found in the 10-K'};
  let best;
  for (const s of starts) {
    let e = s + 1;
    while (e < blocks.length && !NEXT_ITEM.test(blocks[e])) e++;
    // Page headers repeat the "Item 1. Business" heading inside the section: they are not text.
    const body = blocks.slice(s + 1, e).filter(b => !ITEM1.test(b)), n = body.reduce((a, b) => a + words(b), 0);
    if (!best || n > best.n) best = {s, e, body, n};
  }
  if (best.n < 100) return {available: false, reason: 'Item 1 of this 10-K points to other pages of the report instead of holding the text, so there is no section to quote'};
  const paragraphs = [];
  let total = 0;
  for (const b of best.body) {
    // Legal boilerplate about forward-looking statements is not a description of the business.
    if (words(b) < MIN_PARAGRAPH_WORDS || /^table of contents$/i.test(b) || /forward[- ]looking statements/i.test(b)) continue;
    paragraphs.push(b); total += words(b);
    if (total >= maxWords && paragraphs.length >= 2) break;
  }
  if (!paragraphs.length) return {available: false, reason: 'No full paragraph in Item 1 of the 10-K'};
  return {available: true, heading: blocks[best.s], paragraphs, words_quoted: total, words_in_item: best.n, complete: total >= best.n * 0.98};
}

// The description block for a company page: SEC industry, address and the Item 1 quote.
export function describe(profile, filing) {
  const a = profile.addresses?.business;
  const address = a ? [a.street1, a.street2, [a.city, a.stateOrCountry].filter(Boolean).join(', '), a.zipCode].filter(Boolean).join(' · ') : undefined;
  const base = {method: METHOD, sic: profile.sic, sic_description: profile.sic_description, address, phone: profile.phone || undefined, website: profile.website || undefined,
    profile_source: profile.source};
  if (!filing?.available) return {...base, item1: {available: false, reason: filing?.reason ?? 'No 10-K fetched'}};
  const item1 = extractItem1(htmlToBlocks(filing.html));
  return {...base, item1: item1.available ? {...item1, label: 'The company\'s own words, quoted from its 10-K; not checked or edited', source: filing.source} : {...item1, source: filing.source}};
}
