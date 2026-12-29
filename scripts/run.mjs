#!/usr/bin/env node
// Build the research site and research-snapshot/1.
//
//   node scripts/run.mjs [--add TICKER] [--out dist] [--cutoff ISO] [--fixture] [--sp500 DIR]
//
// --add resolves a ticker against the SEC list and adds it to config/coverage.json before building.
// --sp500 reads the nightly S&P 500 batch files (sp500-latest.json, sp500-history.json) from DIR.
// --summaries reads earlier AI summaries (ai-summaries.json) from DIR; new ones are written to <out>/ai-summaries.json.
//   Claude is asked only for a company whose 10-K or method changed, at most AI_MAX_NEW (default 8) per run,
//   and only when CLAUDE_CODE_OAUTH_TOKEN is set.
// --reuse DIR reads the last build's companies (companies-latest.json, written by --cache-out) and
//   researches only tracked companies missing from it: a lookup then fetches one company, not all.
//   Reused companies keep their own build time and data cutoff.
// --cache-out FILE writes this build's companies for the next --reuse.
// --ai-later leaves the --add company's AI summary for a second pass, so its numbers publish first.
// --ai-only TICKER (with --reuse) writes only that company's AI summary into the reused build.
// --layouts DIR keeps filing layouts (FC-1: statement roles and calculation arcs) by accession; a filing
//   never changes, so each is fetched from SEC once and read from DIR afterwards.
// --fixture builds offline from test fixtures (synthetic company), for checking pages without keys.
// Env: MACRO_SNAPSHOT_TOKEN, MACRO_REPO, TIINGO_API_KEY, SEC_USER_AGENT, FINNHUB_API_KEY, CLAUDE_CODE_OAUTH_TOKEN.
import fs from 'node:fs';
import path from 'node:path';
import {loadMacroSnapshot, loadMacroSnapshotFile} from '../sources/macro.mjs';
import {getJson, TICKERS_URL, submissionsUrl, companyFactsUrl, resolveCompany, normalizeTicker, profileOf, coverShares, annualReportHtml, filingLayout} from '../sources/edgar.mjs';
import {layoutNeeds} from '../lib/filing-calc.mjs';
import {updatePrices} from '../sources/tiingo.mjs';
import {getRecommendations} from '../sources/finnhub.mjs';
import {checkPrices, latestPrice, totalReturns} from '../lib/prices.mjs';
import {buildCompany, refreshChecks} from '../lib/company.mjs';
import {buildSectors} from '../lib/sectors.mjs';
import {shownPe} from '../lib/pe-history.mjs';
import {loadSectorMap} from '../lib/sector-map.mjs';
import {macroBackdrop} from '../lib/backdrop.mjs';
import {loadSp500, marketCompare} from '../lib/market.mjs';
import {htmlToBlocks, extractItem} from '../lib/business.mjs';
import {summarize, METHOD as AI_METHOD} from '../lib/summary.mjs';
import {loadLongRun} from '../lib/longrun.mjs';
import {buildResearchSnapshot, checkResearchSnapshot} from '../lib/research-snapshot.mjs';

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const fixture = args.includes('--fixture');
const out = path.resolve(opt('--out') ?? path.join(root, 'dist'));
// The synthetic fixture's filings end in early 2026, so an offline build defaults to a cutoff soon after.
const cutoff = opt('--cutoff') ?? (fixture ? '2026-06-01T00:00:00Z' : new Date().toISOString());
const readJson = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify(v) + '\n'); };
const log = (...m) => console.error(...m);

const fm = readJson('config/concepts.json'), sectors = loadSectorMap(root), shareClasses = readJson('config/share-classes.json'), part1 = readJson('config/part1.json'), val5 = readJson('config/val5.json'), mgmt = readJson('config/mgmt.json'), fin = readJson('config/fin.json');
const longRun = loadLongRun(root, val5.long_run, new Date(cutoff).getUTCFullYear());
const coverageFile = path.join(root, 'config/coverage.json');
const coverage = JSON.parse(fs.readFileSync(coverageFile, 'utf8'));
const env = process.env;
const sec = url => getJson(url, {userAgent: env.SEC_USER_AGENT});

// AI summaries (AI-2), kept per ticker and 10-K so Claude is asked once per new 10-K.
const aiFile = opt('--summaries') ? path.join(path.resolve(opt('--summaries')), 'ai-summaries.json') : undefined;
const aiCache = aiFile && fs.existsSync(aiFile) ? JSON.parse(fs.readFileSync(aiFile, 'utf8')) : {format: 'ai-summaries/1', companies: {}};
let aiBudget = Number(env.AI_MAX_NEW ?? 8);
async function aiSummary(ticker, name, annual, fetchPrior) {
  if (!annual?.available) return {available: false, reason: `No 10-K: ${annual?.reason ?? 'not fetched'}`};
  const blocks = htmlToBlocks(annual.html);
  const item1 = extractItem(blocks, '1', {maxWords: Infinity});
  if (!item1.available) return {available: false, reason: `No Item 1 text to summarize: ${item1.reason}`};
  const item1a = extractItem(blocks, '1A', {maxWords: Infinity});
  const prev = aiCache.companies[ticker];
  // Kept until a new 10-K is filed or the method changes; the prior 10-K is fetched only when needed.
  if (prev && prev.method === AI_METHOD && prev.accession === annual.source.accession) return prev;
  if (!env.CLAUDE_CODE_OAUTH_TOKEN) return {available: false, reason: 'Not written yet: this build has no Claude token'};
  if (aiBudget <= 0) return {available: false, reason: 'Waiting: this run reached its limit of new AI summaries; the next run writes it'};
  aiBudget--;
  let prior;
  try { prior = await fetchPrior(); } catch (e) { prior = {available: false, reason: e.message}; }
  const pb = prior.available ? htmlToBlocks(prior.html) : [];
  const r = summarize({name, item1, item1a, prior1: prior.available ? extractItem(pb, '1', {maxWords: Infinity}) : prior, prior1a: prior.available ? extractItem(pb, '1A', {maxWords: Infinity}) : prior,
    source: annual.source, priorSource: prior.source});
  log(`${ticker}: AI summary ${r.available ? 'written' : `failed: ${r.reason}`}${r.usage ? ` (${r.usage.input_tokens} in, ${r.usage.output_tokens} out tokens; ${r.removed?.length ?? 0} items dropped)` : ''}`);
  if (r.available || r.usage) aiCache.companies[ticker] = r;   // a failed quote check is kept; a failed call is retried next run
  return r;
}

// Tiingo price history kept between builds (--prices); never published.
const priceDir = opt('--prices') ? path.resolve(opt('--prices')) : undefined;

// FC-1: layouts of the filings that could fill a gap, from the --layouts folder or SEC.
const layoutDir = opt('--layouts') ? path.resolve(opt('--layouts')) : undefined;
async function layoutsFor(cik, companyFacts) {
  const out = [];
  for (const need of layoutNeeds(companyFacts, fm, {cutoff})) {
    const file = layoutDir && path.join(layoutDir, `${need.accession}.json`);
    let layout = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
    if (layout?.format !== 'filing-layout/1') {
      try { layout = await filingLayout(cik, need, {userAgent: env.SEC_USER_AGENT}); }
      catch (e) { log(`  layout ${need.accession}: ${e.message}`); continue; }
      if (file) writeJson(file, layout);
    }
    out.push({...layout, lines: need.lines});
  }
  return out;
}

async function main() {
  const macro = fixture ? loadMacroSnapshotFile(path.join(root, 'test/fixtures/macro-snapshot-2026-12-13.json'))
    : await loadMacroSnapshot({repo: env.MACRO_REPO ?? 'dw2x557ky8-dev/macro-dashboard', token: env.MACRO_SNAPSHOT_TOKEN});
  const sp500 = loadSp500(opt('--sp500'), {cutoff});
  log(sp500.available ? `S&P 500 batch ${sp500.latest.price_date}: P/E ${sp500.latest.index.value ?? sp500.latest.index.reason}` : `S&P 500 batch unavailable: ${sp500.reason}`);
  log(macro.available ? `Macro snapshot ${macro.provenance.asset} (${macro.provenance.sha256.slice(0, 12)})` : `Macro snapshot unavailable: ${macro.reason}`);

  const companies = [], failed = [];
  let tickers = {}, lookupFailed;
  // Last build's companies, by ticker, with when each was built (--reuse).
  const reuseFile = opt('--reuse') ? path.join(path.resolve(opt('--reuse')), 'companies-latest.json') : undefined;
  const reused = new Map(), built = new Map();
  // --fallback: the same file, used only for a company whose prices can't be read and were never kept.
  const fallbackFile = opt('--fallback') ? path.join(path.resolve(opt('--fallback')), 'companies-latest.json') : undefined;
  const fallback = new Map();
  // The last build's wording, for the half-point rule (VAL-5). A lookup researches a company
  // again when it was last built under older rules, rather than show the two side by side.
  const lastWord = new Map(), current = c => !c.company.part3?.checks || c.company.part3.checks.method === val5.version;
  if (fallbackFile && fs.existsSync(fallbackFile)) {
    const cache = JSON.parse(fs.readFileSync(fallbackFile, 'utf8'));
    if (cache.format === 'research-cache/1') for (const c of cache.companies) {
      if (c.company.part3?.checks?.word) lastWord.set(c.company.ticker, c.company.part3.checks.word);
      if (c.company.price?.available) fallback.set(c.company.ticker, c);
    }
    log(`Earlier companies with prices to fall back on: ${fallback.size}`);
  }
  if (reuseFile && fs.existsSync(reuseFile)) {
    const cache = JSON.parse(fs.readFileSync(reuseFile, 'utf8'));
    if (cache.format === 'research-cache/1') for (const c of cache.companies) if (current(c)) reused.set(c.company.ticker, c);
    log(`Reusing ${reused.size} companies from the build of ${cache.generated_at}`);
  } else if (reuseFile) log('No earlier build to reuse; researching every company');
  const aiOnly = opt('--ai-only')?.toUpperCase(), aiLater = args.includes('--ai-later') ? opt('--add')?.toUpperCase() : undefined;
  if (fixture) {
    const facts = readJson('test/fixtures/companyfacts-synthetic.json');
    const rows = synthPrices();
    companies.push(buildCompany({ticker: 'XMPL', profile: {cik: '0000000001', name: 'Synthetic Example Corp (test data)', sic: 3571, sic_description: 'Electronic computers', exchanges: ['test'], tickers: ['XMPL'], source: {publisher: 'SEC', kind: 'fixture'}},
      companyFacts: facts, factsArtifact: {sha256: 'fixture', retrieved_at: cutoff}, priceRows: rows, priceArtifact: {url: 'fixture', retrieved_at: cutoff}, macro},
      {fm, sectors, shareClasses, coverage, cutoff, part1, sp500, val5, mgmt, fin, longRun, market: checkPrices(rows, {cutoff})}));
  } else {
    tickers = (await sec(TICKERS_URL)).json;
    const add = opt('--add');
    if (add) {
      const r = resolveCompany(tickers, add);
      if (!r.available) { log(`Lookup "${add}": ${r.reason}`); lookupFailed = {query: add, reason: r.reason, at: new Date().toISOString()}; }
      else if (!coverage.companies.some(c => c.ticker === r.ticker)) {
        coverage.companies.push({ticker: r.ticker, added: new Date().toISOString().slice(0, 10)});
        fs.writeFileSync(coverageFile, JSON.stringify(coverage, null, 2) + '\n');
        log(`Tracking ${r.ticker} (${r.name})`);
      }
    }
    let priceLimit;   // Tiingo's monthly limit was reached: don't ask it again for the other companies
    // The S&P 500 fund's prices for the risk line; a few years are enough, which saves Tiingo's bandwidth.
    // Asked for only once a company is researched, so a build that reuses them all costs nothing.
    let market, marketAsked = false;
    const loadMarket = async () => {
      if (marketAsked) return;
      marketAsked = true;
      try {
        const t = val5.risk.benchmark, file = priceDir && path.join(priceDir, `${t}.json`), stored = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
        const from = new Date(Date.parse(cutoff) - val5.risk.history_years * 365.25 * 864e5).toISOString().slice(0, 10);
        const p = await updatePrices(t, stored, {apiKey: env.TIINGO_API_KEY, startDate: from});
        market = checkPrices(p.rows, {cutoff});
        if (file && p.history && !p.stale) writeJson(file, p.history);
        if (/monthly bandwidth/i.test(p.stale)) priceLimit = p.stale.replace(` for ${t}`, '');
      } catch (e) { log(`S&P 500 fund prices: ${e.message}`); if (/monthly bandwidth/i.test(e.message)) priceLimit = e.message.replace(` for ${val5.risk.benchmark}`, ''); }
    };
    for (const {ticker} of coverage.companies) {
      try {
        const again = reused.get(ticker);
        if (again && ticker !== aiOnly) { companies.push(again.company); built.set(ticker, again.built); continue; }
        const r = resolveCompany(tickers, ticker);
        if (!r.available) { failed.push({ticker, reason: r.reason}); continue; }
        const sub = await sec(submissionsUrl(r.cik));
        if (again) {   // --ai-only: everything but the AI summary comes from the first pass
          let annual;
          try { annual = await annualReportHtml(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT}); } catch (e) { annual = {available: false, reason: e.message}; }
          again.company.part2.ai_summary = await aiSummary(r.ticker, again.company.name, annual, () => annualReportHtml(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT, which: 1}));
          companies.push(again.company); built.set(ticker, again.built); continue;
        }
        const profile = profileOf(sub.json, sub.artifact);
        let companyFacts, factsArtifact;
        try { ({json: companyFacts, artifact: factsArtifact} = await sec(companyFactsUrl(r.cik))); }
        catch (e) { if (!/ 404 /.test(e.message)) throw e; }   // no XBRL facts yet: a new listing
        let cover;
        try { cover = await coverShares(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT}); } catch (e) { cover = {available: false, reason: e.message}; }
        let annual;
        try { annual = await annualReportHtml(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT}); } catch (e) { annual = {available: false, reason: e.message}; }
        const layouts = companyFacts ? await layoutsFor(r.cik, companyFacts) : [];
        await loadMarket();
        let priceRows = [], priceArtifact, priceReason, priceStale;
        try {
          const file = priceDir && path.join(priceDir, `${r.ticker}.json`), stored = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
          const p = await updatePrices(r.ticker, stored, {apiKey: env.TIINGO_API_KEY, ...(priceLimit ? {fetch: async () => { throw Error(priceLimit); }} : {})});
          priceRows = p.rows; priceArtifact = p.artifact; priceReason = p.reason; priceStale = p.stale;
          if (file && p.history && !p.stale) writeJson(file, p.history);
        } catch (e) { priceReason = e.message; priceStale = e.message; }
        if (/monthly bandwidth/i.test(priceStale)) priceLimit ??= priceStale.replace(` for ${r.ticker}`, '');
        if (priceStale) console.log(`::warning::${r.ticker}: no new prices. ${priceStale}`);
        const input = {ticker: r.ticker, profile, companyFacts, factsArtifact, priceRows, priceArtifact, priceReason, macro, cover, annual, layouts, previousWord: lastWord.get(r.ticker)}, options = {fm, sectors, shareClasses, coverage, cutoff, part1, sp500, val5, mgmt, fin, longRun, market};
        // No prices at all: keep the last build that had them, with its own date, rather than show n/a.
        const last = priceStale && !priceRows.length ? fallback.get(r.ticker) : undefined;
        if (last) {
          const company = last.company;
          company.health = {...company.health, prices_stale: priceStale};
          refreshChecks(company, input, options);
          if (company.part3) company.part3.market = marketCompare(company.part3.own_pe, company.sector, sp500);
          if (company.part2 && !company.part2.ai_summary?.available) company.part2.ai_summary = await aiSummary(r.ticker, profile.name, annual, () => annualReportHtml(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT, which: 1}));
          companies.push(company); built.set(r.ticker, last.built);
          log(`${r.ticker}: kept from the build of ${last.built.generated_at}, prices to ${company.price.date}`);
          continue;
        }
        let recommendations;
        try { recommendations = await getRecommendations(r.ticker, {apiKey: env.FINNHUB_API_KEY}); } catch (e) { recommendations = {available: false, reason: `Finnhub: ${e.message}`}; }
        companies.push(buildCompany({...input, recommendations}, options));
        if (priceStale) companies.at(-1).health.prices_stale = priceStale;
        companies.at(-1).part2.ai_summary = r.ticker === aiLater && !aiCache.companies[r.ticker]
          ? {available: false, pending: true, reason: 'Being written now; reload this page in about a minute'}
          : await aiSummary(r.ticker, profile.name, annual, () => annualReportHtml(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT, which: 1}));
        const c = companies.at(-1), L = c.statements.lines, fy = k => L[k].series.filter(f => f.available && f.period.type === 'FY').slice(-2).map(f => `${f.period.end}=${f.value}${f.source ? '' : '*'}`).join(' ');
        // One line per company in the job log, so a run can be checked against the 10-K without the site.
        log(`${r.ticker}: ok | revenue FY ${fy('revenue')} (${L.revenue.series.at(-1)?.source?.concept ?? 'derived'}) | net income FY ${fy('net_income')} | shares ${c.valuation.market_cap.inputs?.[1]?.value ?? c.valuation.market_cap.reason} (${c.valuation.market_cap.inputs?.[1]?.calculation?.formula?.slice(0, 60) ?? c.valuation.market_cap.inputs?.[1]?.note?.slice(0, 40) ?? 'filed'}) | cover ${cover.available ? cover.classes.map(k => `${k.member}=${k.value}@${k.date}`).join(',') : cover.reason} | checks ${c.statements.checks.map(k => (k.ok ? '+' : '-') + k.id).join(' ')}`);
        // FR-1: a figure that stopped while the filings go on. A likely new tag is a GitHub warning
        // annotation, so it shows on the run's page; the concept map needs the tag added.
        for (const k of c.statements.checks.filter(k => k.id.startsWith('rebuild:'))) console.log(`::warning::${r.ticker}: ${k.detail}`);
        if (layouts.length) log(`${r.ticker}: ${layouts.length} filing layouts read for rebuilds (FC-1)`);
        for (const k of c.statements.checks.filter(k => k.id.startsWith('fresh:')))
          console.log(`${k.candidates.length ? '::warning::' : ''}${r.ticker}: ${k.detail} (${k.warning})`);
      } catch (e) {
        failed.push({ticker, reason: e.message});
        log(`${ticker}: ${e.message}`);
      }
    }
  }

  const sectorViews = buildSectors(companies, sectors, {macro});

  const methods = {fm: fm.version, valuation: 'VAL-1', sectors: sectors.version, share_classes: shareClasses.version};
  const snap = buildResearchSnapshot({companies, failed, sectors: sectorViews, macro, methods, cutoff});
  const errors = checkResearchSnapshot(snap);
  if (errors.length) { log('research-snapshot/1 failed its checks:\n' + errors.slice(0, 20).join('\n')); process.exit(1); }

  fs.rmSync(out, {recursive: true, force: true});
  fs.mkdirSync(out, {recursive: true});
  for (const f of fs.readdirSync(path.join(root, 'site'))) fs.copyFileSync(path.join(root, 'site', f), path.join(out, f));
  writeJson(path.join(out, 'research-snapshot.json'), snap);
  if (macro.available) fs.writeFileSync(path.join(out, 'macro-snapshot.json'), macro.bytes);   // the exact macro file behind this build
  const stamp = {generated_at: snap.generated_at, as_of: snap.as_of};
  for (const c of companies) writeJson(path.join(out, `data/companies/${c.ticker}.json`), {...(built.get(c.ticker) ?? stamp), ...c,
    backdrop: macroBackdrop(macro, {sector: c.sector?.id ? {...sectors.sectors.find(s => s.id === c.sector.id), version: sectors.version} : undefined, outlookModules: sectors.outlook_modules})});
  for (const s of sectorViews) writeJson(path.join(out, `data/sectors/${s.id}.json`), {generated_at: snap.generated_at, as_of: snap.as_of, ...s,
    sp500: sp500.available ? {...(sp500.latest.sectors.find(x => x.id === s.id) ?? {available: false, reason: 'Not in the batch'}), price_date: sp500.latest.price_date, holdings_as_of: sp500.latest.holdings_as_of} : {available: false, reason: sp500.reason},
    companies: companies.filter(c => c.sector?.id === s.id).map(c => ({ticker: c.ticker, name: c.name, price: c.price, market_cap: c.valuation.market_cap, pe_ttm: shownPe(c), operating_margin: c.ratios.operating_margin, return_1y: c.returns['1y']}))});
  // With reused companies, the site's data cutoff is the oldest company's.
  const oldest = [...built.values()].reduce((o, b) => b.as_of.cutoff < o.cutoff ? b.as_of : o, snap.as_of);
  writeJson(path.join(out, 'data/index.json'), {generated_at: snap.generated_at, as_of: oldest, lineage: snap.lineage,
    ...(built.size ? {reused: {companies: built.size, note: 'These companies come from an earlier build and keep its date'}} : {}),
    backdrop: macroBackdrop(macro, {outlookModules: sectors.outlook_modules}),
    sp500: sp500.available ? {available: true, method: sp500.latest.method, formula: sp500.latest.formula, price_date: sp500.latest.price_date, holdings_as_of: sp500.latest.holdings_as_of, file_sha256: sp500.source.sha256,
      index: sp500.latest.index, sectors: sp500.latest.sectors.map(x => ({id: x.id, ff: x.ff, code: x.code, name: x.name, available: x.available, value: x.value, reason: x.reason, coverage: x.coverage})), excluded: sp500.latest.excluded} : {available: false, reason: sp500.reason},
    companies: [...companies.map(c => ({ticker: c.ticker, name: c.name, sector: c.sector, price: c.price, market_cap: c.valuation.market_cap, pe_ttm: shownPe(c), return_1y: c.returns['1y']})),
      ...failed.map(f => ({ticker: f.ticker, available: false, reason: f.reason}))],
    sectors: sectorViews.map(s => ({id: s.id, ff: s.ff, code: s.code, name: s.name, detail: s.detail, members: s.members})),
    ...(lookupFailed ? {lookup_failed: lookupFailed} : {})});
  if (!fixture) writeJson(path.join(out, 'ai-summaries.json'), aiCache);
  if (opt('--cache-out')) writeJson(path.resolve(opt('--cache-out')), {format: 'research-cache/1', generated_at: snap.generated_at,
    companies: companies.map(c => ({built: built.get(c.ticker) ?? stamp, company: c}))});
  writeJson(path.join(out, 'data/tickers.json'), Object.values(tickers).map(t => [normalizeTicker(t.ticker), t.title]));
  log(`Built ${companies.length} companies (${failed.length} failed) into ${out}`);
}

// Offline fixture prices (synthetic): weekdays from 2019, a steady climb.
function synthPrices() {
  const rows = []; let d = new Date('2019-01-02'), i = 0;
  while (d < new Date(cutoff)) { if (d.getUTCDay() % 6) { const c = 10 + i * 0.0055 + Math.sin(i / 20) * 0.6; rows.push({date: d.toISOString(), close: c, adjClose: c, divCash: 0, splitFactor: 1}); i++; } d = new Date(d.getTime() + 864e5); }
  return rows;
}

main().catch(e => { console.error(e); process.exit(1); });
