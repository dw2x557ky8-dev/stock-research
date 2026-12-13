#!/usr/bin/env node
// Build the research site and research-snapshot/1.
//
//   node scripts/run.mjs [--add TICKER] [--out dist] [--cutoff ISO] [--fixture]
//
// --add resolves a ticker against the SEC list and adds it to config/coverage.json before building.
// --fixture builds offline from test fixtures (synthetic company), for checking pages without keys.
// Env: MACRO_SNAPSHOT_TOKEN, MACRO_REPO, TIINGO_API_KEY, SEC_USER_AGENT.
import fs from 'node:fs';
import path from 'node:path';
import {loadMacroSnapshot, loadMacroSnapshotFile} from '../sources/macro.mjs';
import {getJson, TICKERS_URL, submissionsUrl, companyFactsUrl, resolveCompany, normalizeTicker, profileOf, coverShares} from '../sources/edgar.mjs';
import {getPrices} from '../sources/tiingo.mjs';
import {checkPrices, latestPrice, totalReturns} from '../lib/prices.mjs';
import {buildCompany} from '../lib/company.mjs';
import {buildSectors} from '../lib/sectors.mjs';
import {macroBackdrop} from '../lib/backdrop.mjs';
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

const fm = readJson('config/concepts.json'), sectors = readJson('config/sectors.json'), shareClasses = readJson('config/share-classes.json');
const coverageFile = path.join(root, 'config/coverage.json');
const coverage = JSON.parse(fs.readFileSync(coverageFile, 'utf8'));
const env = process.env;
const sec = url => getJson(url, {userAgent: env.SEC_USER_AGENT});

async function main() {
  const macro = fixture ? loadMacroSnapshotFile(path.join(root, 'test/fixtures/macro-snapshot-2026-12-13.json'))
    : await loadMacroSnapshot({repo: env.MACRO_REPO ?? 'dw2x557ky8-dev/macro-dashboard', token: env.MACRO_SNAPSHOT_TOKEN});
  log(macro.available ? `Macro snapshot ${macro.provenance.asset} (${macro.provenance.sha256.slice(0, 12)})` : `Macro snapshot unavailable: ${macro.reason}`);

  const companies = [], failed = [];
  let tickers = {};
  if (fixture) {
    const facts = readJson('test/fixtures/companyfacts-synthetic.json');
    const rows = synthPrices();
    companies.push(buildCompany({ticker: 'XMPL', profile: {cik: '0000000001', name: 'Synthetic Example Corp (test data)', sic: 3571, sic_description: 'Electronic computers', exchanges: ['test'], tickers: ['XMPL'], source: {publisher: 'SEC', kind: 'fixture'}},
      companyFacts: facts, factsArtifact: {sha256: 'fixture', retrieved_at: cutoff}, priceRows: rows, priceArtifact: {url: 'fixture', retrieved_at: cutoff}, macro},
      {fm, sectors, shareClasses, coverage, cutoff}));
  } else {
    tickers = (await sec(TICKERS_URL)).json;
    const add = opt('--add');
    if (add) {
      const r = resolveCompany(tickers, add);
      if (!r.available) { log(`Lookup "${add}": ${r.reason}`); writeJson(path.join(out, 'data/lookup-failed.json'), {query: add, ...r, at: new Date().toISOString()}); }
      else if (!coverage.companies.some(c => c.ticker === r.ticker)) {
        coverage.companies.push({ticker: r.ticker, added: new Date().toISOString().slice(0, 10)});
        fs.writeFileSync(coverageFile, JSON.stringify(coverage, null, 2) + '\n');
        log(`Tracking ${r.ticker} (${r.name})`);
      }
    }
    for (const {ticker} of coverage.companies) {
      try {
        const r = resolveCompany(tickers, ticker);
        if (!r.available) { failed.push({ticker, reason: r.reason}); continue; }
        const sub = await sec(submissionsUrl(r.cik));
        const profile = profileOf(sub.json, sub.artifact);
        let companyFacts, factsArtifact;
        try { ({json: companyFacts, artifact: factsArtifact} = await sec(companyFactsUrl(r.cik))); }
        catch (e) { if (!/ 404 /.test(e.message)) throw e; }   // no XBRL facts yet: a new listing
        let cover;
        try { cover = await coverShares(r.cik, sub.json, {userAgent: env.SEC_USER_AGENT}); } catch (e) { cover = {available: false, reason: e.message}; }
        let priceRows = [], priceArtifact, priceReason;
        try { const p = await getPrices(r.ticker, {apiKey: env.TIINGO_API_KEY}); priceRows = p.rows; priceArtifact = p.artifact; priceReason = p.reason; }
        catch (e) { priceReason = e.message; }
        companies.push(buildCompany({ticker: r.ticker, profile, companyFacts, factsArtifact, priceRows, priceArtifact, priceReason, macro, cover}, {fm, sectors, shareClasses, coverage, cutoff}));
        const c = companies.at(-1), L = c.statements.lines, fy = k => L[k].series.filter(f => f.available && f.period.type === 'FY').slice(-2).map(f => `${f.period.end}=${f.value}${f.source ? '' : '*'}`).join(' ');
        // One line per company in the job log, so a run can be checked against the 10-K without the site.
        log(`${r.ticker}: ok | revenue FY ${fy('revenue')} (${L.revenue.series.at(-1)?.source?.concept ?? 'derived'}) | net income FY ${fy('net_income')} | shares ${c.valuation.market_cap.inputs?.[1]?.value ?? c.valuation.market_cap.reason} (${c.valuation.market_cap.inputs?.[1]?.calculation?.formula?.slice(0, 60) ?? c.valuation.market_cap.inputs?.[1]?.note?.slice(0, 40) ?? 'filed'}) | cover ${cover.available ? cover.classes.map(k => `${k.member}=${k.value}@${k.date}`).join(',') : cover.reason} | checks ${c.statements.checks.map(k => (k.ok ? '+' : '-') + k.id).join(' ')}`);
      } catch (e) {
        failed.push({ticker, reason: e.message});
        log(`${ticker}: ${e.message}`);
      }
    }
  }

  // Sector ETFs, for sectors that have members.
  const etfs = {};
  for (const s of sectors.sectors) {
    if (!companies.some(c => c.sector?.id === s.id)) continue;
    try {
      const p = fixture ? {rows: synthPrices(), artifact: {url: 'fixture'}} : await getPrices(s.etf, {apiKey: env.TIINGO_API_KEY});
      const checked = checkPrices(p.rows, {cutoff});
      etfs[s.etf] = {price: latestPrice(checked, p.artifact), returns: totalReturns(checked, p.artifact)};
    } catch (e) { etfs[s.etf] = {reason: e.message}; }
  }
  const sectorViews = buildSectors(companies, sectors, {macro, etfs});

  const methods = {fm: fm.version, valuation: 'VAL-1', sectors: sectors.version, share_classes: shareClasses.version};
  const snap = buildResearchSnapshot({companies, failed, sectors: sectorViews, macro, methods, cutoff});
  const errors = checkResearchSnapshot(snap);
  if (errors.length) { log('research-snapshot/1 failed its checks:\n' + errors.slice(0, 20).join('\n')); process.exit(1); }

  fs.rmSync(out, {recursive: true, force: true});
  fs.mkdirSync(out, {recursive: true});
  for (const f of fs.readdirSync(path.join(root, 'site'))) fs.copyFileSync(path.join(root, 'site', f), path.join(out, f));
  writeJson(path.join(out, 'research-snapshot.json'), snap);
  if (macro.available) fs.writeFileSync(path.join(out, 'macro-snapshot.json'), macro.bytes);   // the exact macro file behind this build
  for (const c of companies) writeJson(path.join(out, `data/companies/${c.ticker}.json`), {generated_at: snap.generated_at, as_of: snap.as_of, ...c,
    backdrop: macroBackdrop(macro, {sector: c.sector?.id ? {...sectors.sectors.find(s => s.id === c.sector.id), version: sectors.version} : undefined, outlookModules: sectors.outlook_modules})});
  for (const s of sectorViews) writeJson(path.join(out, `data/sectors/${s.id}.json`), {generated_at: snap.generated_at, as_of: snap.as_of, ...s,
    companies: companies.filter(c => c.sector?.id === s.id).map(c => ({ticker: c.ticker, name: c.name, price: c.price, market_cap: c.valuation.market_cap, pe_ttm: c.valuation.pe_ttm, operating_margin: c.ratios.operating_margin, return_1y: c.returns['1y']}))});
  writeJson(path.join(out, 'data/index.json'), {generated_at: snap.generated_at, as_of: snap.as_of, lineage: snap.lineage,
    backdrop: macroBackdrop(macro, {outlookModules: sectors.outlook_modules}),
    companies: [...companies.map(c => ({ticker: c.ticker, name: c.name, sector: c.sector, price: c.price, market_cap: c.valuation.market_cap, pe_ttm: c.valuation.pe_ttm, return_1y: c.returns['1y']})),
      ...failed.map(f => ({ticker: f.ticker, available: false, reason: f.reason}))],
    sectors: sectorViews.map(s => ({id: s.id, name: s.name, etf: s.etf, members: s.members}))});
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
