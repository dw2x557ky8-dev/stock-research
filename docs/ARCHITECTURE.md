# Research app: architecture and data sources (proposal)

Status: **agreed** (2026-12-13): snapshot fetch option B, Tiingo for prices, on-demand lookup with
AAPL, GOOG, MP and BRK-B preloaded.

## 1. Goal and limits

Company-by-company and sector research, set against the macro picture from the dashboard.

- **In scope**: company pages (financials from SEC filings, price history, valuation), sector views
  that roll companies up and link them to macro modules, a macro backdrop panel on every page, and a
  versioned `research-snapshot.json` for the future asset-management app.
- **Not built here**: anything the dashboard already computes. Rates, inflation, growth, nominal
  spending vs the 4.5% target, recession risk, module scores and the outlook questions are read from
  `snapshot.json` and shown as they are. This app never re-derives or re-scores them.
- **Data flow**: dashboard → this app → asset-management app. Nothing is written back upstream.

## 2. Shape

The same shape as the dashboard, so both are maintained the same way: Node 24 ES modules with
almost no dependencies, run only in GitHub Actions (nothing needs Joshua's PC), output a static
site plus one JSON contract.

```
sources            acquire               validate            compute                publish
---------          -----------           ----------          ---------              ---------
SEC EDGAR    ─┐    raw files kept,       JSON Schema +       facts → statements     research-snapshot.json
price source ─┼──► each with SHA-256 ──► accounting and ───► valuation (VAL-1)  ──► (GitHub release asset)
macro snap.  ─┘    and retrieved_at      unit checks         sector rollups (SM-2)  static site on Cloudflare
                                         (rejects recorded)                         Pages behind Access
```

- **Store**: none in v1. SEC filings never change once filed and Tiingo history is re-served in
  full, so each run re-fetches and records each file's URL, SHA-256 and retrieval time. The exact
  macro snapshot behind each build is kept beside the research snapshot (section 8). A SQLite store,
  as the dashboard has, is added only if a source turns out to change history silently.
- **Schedule**: a daily run after the US close (about 18:30 New York) for prices, filings and a new
  snapshot, plus a manual "add company" run. Filings arrive at most a few times a quarter per
  company; prices once a day. More frequent runs add nothing.
- **Coverage**: any US-listed company can be **looked up on demand** (section 2a). A *tracked* list
  (`config/coverage.json`) holds the preloaded companies and every company looked up so far; the
  daily run refreshes those. Preloaded test set:
  **AAPL, GOOG, MP, BRK-B**. Anthropic (ANT) was considered but listed on Nasdaq only in late
  November 2026, so it has no 10-K or 10-Q facts and under a month of prices yet; it is kept as a
  recorded fixture for the "new listing" path (everything `available: false` with reasons) and can
  join the preloaded set once it has filed a 10-Q.
- **Hosting**: Cloudflare Pages behind Cloudflare Access with the same email sign-in as the
  dashboard. Private, nothing public.

## 2a. On-demand lookup

A lookup box on every page takes a ticker or company name:

1. The page asks a small **Pages Function** (inside the same Cloudflare Access protection) to resolve
   the ticker against SEC `company_tickers.json`. Unknown tickers get a plain "not found".
2. If the company is already tracked, its page opens at once.
3. If not, the function starts the `lookup` workflow in this repo (`workflow_dispatch` with the
   ticker, the same way the dashboard's scheduler Worker starts its builds) and shows "building,
   about 2 to 3 minutes". The workflow runs the normal pipeline for that one company, adds it to the
   tracked list, and deploys the site; the waiting page then reloads into the company page.
4. The work runs on GitHub Actions, so it finishes whether or not the page stays open. The page only
   watches: `GET /api/lookup?ticker=` reads the run's state (queued, running, done, failed) from
   GitHub, the page checks again as soon as it is shown, and a failed run gets a Try again button.
   `POST` does not start a second run while one for the same ticker is queued or running (every run
   re-reads all tracked companies' prices, so duplicates use up the free Tiingo allowance).
   The site ships a `404.html` so a missing data file is a real 404, not the app page.
5. A lookup researches only the new company (2026-12-15). Every build saves its companies to the
   Actions cache (`--cache-out`; not a release, since the repository is public and the cache holds
   Tiingo price history); a lookup restores it (`--reuse`) and keeps each reused company's own build
   time and data cutoff, so the index's cutoff is the oldest one. The numbers publish first; the new
   company's AI summary follows in a second pass (`--ai-later`, then `--ai-only`) and a second
   publish, and the waiting page opens the company as soon as its file is up. Lookups do not
   publish the research snapshot; the nightly full build does.
6. Prices are kept between builds (2026-12-27). Tiingo's free account has a monthly bandwidth limit;
   downloading every full history in every build used it up on 2026-12-23, and the site was published
   without prices. Price history now stays in the Actions cache (`--prices`, private like the companies
   cache), so a build downloads only the days since the last one (nothing when no trading day has closed since), and the full history every 60 days or
   when a kept close was corrected. If Tiingo refuses, the kept prices stay; a company with no kept
   prices keeps its last build that had them (`--fallback`), with that build's date. Both are flagged
   on the company page and as warnings on the run.

Why not compute in the Worker directly: a large company's EDGAR facts file is several MB of JSON,
which needs more CPU time than the free Workers plan allows, and it would mean a second copy of the
pipeline outside the store and its checks. If the 2 to 3 minute first-lookup wait turns out to be
annoying, the upgrade is the paid Workers plan running the same pure-ESM core, writing results to
R2; the data model does not change.

## 3. Data sources

| Need | Source | Why | Notes |
| --- | --- | --- | --- |
| Macro context | Dashboard `snapshot.json` | The only macro input. | Fetched as in [Decision 0001](DECISION-0001-macro-snapshot-fetch.md). |
| Ticker → CIK, name, SIC code | SEC `company_tickers.json` and `submissions/CIK##########.json` | Free, official. | SIC gives a sector without a paid classification (GICS is licensed). |
| Financial statements | SEC XBRL `api/companyfacts/CIK##########.json` | Every tagged fact from 10-K/10-Q/8-K with accession number, form, fiscal period and **filed date**. | Free, no key. SEC fair access: at most 10 requests/second and a declared User-Agent with a contact address, kept as a secret (`SEC_USER_AGENT`), never in code. |
| Filing text when tags fall short | SEC filing index for the accession | Fallback only, linked rather than parsed in v1. | |
| Daily prices (split- and dividend-adjusted) | **Tiingo** end-of-day API (free account, key in `TIINGO_API_KEY`) | Clean adjusted history back decades, split and dividend fields, documented API. | Free accounts are for personal and internal use with no redistribution; a private app read only by Joshua's own apps fits that. Hourly, daily and monthly-symbol caps apply, so a watchlist of tens of names is fine; check the pricing page for the current numbers before relying on more. |
| Price cross-check | SEC shares outstanding + a second price source (Stooq, if its key is obtained) | Catch bad prints and missed splits. | Stooq started requiring an API key in March 2026. Optional in v1. |

Rejected: scraping Yahoo or similar (unofficial, breaks, terms), paid fundamentals feeds (EDGAR is
the primary source they resell), and pulling S&P 500, VIX or Treasury yields from a price API (the
dashboard already carries `E-M3.sp500`, `E-M4.vix` and the Treasury curve).

## 4. Provenance and validation

Every number on a page or in the output is a **fact** with its origin attached, mirroring the
dashboard's `evidence` (observation id, source, artifact SHA-256):

```jsonc
{ "value": 391035000000, "unit": "USD", "period": { "start": "2023-10-01", "end": "2024-09-28", "fp": "FY" },
  "source": { "publisher": "SEC", "kind": "xbrl", "concept": "us-gaap:Revenues", "form": "10-K",
              "accession": "0000320193-24-000123", "filed": "2024-11-01",
              "url": "https://www.sec.gov/…", "artifact_sha256": "…", "retrieved_at": "…" },
  "validation": { "status": "valid", "checks": ["unit", "period", "identity:balance"] } }
```

Computed values (TTM revenue, EV, P/E) carry `calculation` (a named formula and its `method`
version) and `inputs` (the facts used), so any number can be traced back to a filing line or a
price print.

Rules:

- **Point in time.** A research snapshot at cutoff *T* only uses filings with `filed < T` and
  prices dated before *T*. Restated figures replace older ones from their own filed date on; both
  are kept. This matches the dashboard's cutoff rule and keeps old snapshots reproducible.
- **Schema checks** on every input file (EDGAR shapes, Tiingo rows, the macro snapshot).
- **Accounting checks**: assets = liabilities + equity (within 0.5%), quarterly figures sum to the
  fiscal year where both exist, units are USD or shares as the concept requires, periods do not
  overlap ambiguously.
- **Price checks**: no non-positive prices, flag daily moves over 40% unless a split or a filing
  explains them, adjusted vs raw consistent with the split factors.
- **Concept mapping** is a small, versioned table (`FM-1`, then `FM-2`, `FM-3`, now `FM-10`: see `config/concepts.json` for what changed) from statement lines to ordered lists of
  XBRL concepts (for example revenue: `Revenues`, `RevenueFromContractWithCustomerExcludingAssessedTax`, …).
  Which concept was used is recorded on the fact.
- **Freshness check** (`FR-1`, `lib/freshness.mjs`): companies sometimes move a figure to a new
  XBRL tag (Lockheed's 2026 10-Qs, D&A; Jacobs since 2018, revenue). A line that is blank as too
  old while the company's other figures are current gets a `fresh:<line>` data check, and its blank
  reason names the tags that carry the same nonzero value for at least two of its periods and have
  later values. It also lists, as suggestions, tags the US-GAAP taxonomy names as a direct part of
  one of the line's approved tags that have nonzero values after the line stops (taxonomy
  suggestions: the taxonomy lists several breakdowns of a total side by side, so a part is often
  not the company's whole figure). A likely new tag or a suggestion is a warning annotation on the
  build run. The check never uses a candidate's values: adding the tag to the concept map is a
  change Joshua approves tag by tag. Lines filed only once
  a year with no candidate are not flagged, nor is a backup line (`backup_for`, such as
  `debt_total`) while a line it backs up is current.
- **Rebuilt from the filing's own arithmetic** (`FC-1`, `lib/filing-calc.mjs`): some companies
  leave out a line the app needs (TJX and D.R. Horton file no operating income, Oracle no pretax
  total, Adobe tags its long-term debt only as `LongTermDebt`). For the recent 10-Ks and 10-Qs with
  such a gap, the build reads the filing's statement list (`FilingSummary.xml`) and calculation
  linkbase (how its lines add up) from EDGAR, kept per accession in the Actions cache. A missing
  value is rebuilt only from relationships the filing declares and only from filed values:
  operating income = the parts of pretax income that the US-GAAP taxonomy places under operating
  income, leaving out write-downs of investments (Joshua, 2026-12-16: to become a separate value;
  they are recorded beside the figure), kept only if all parts add up to the filed pretax income (within 0.5%); pretax income =
  domestic + foreign where the filing adds them together, kept only if it equals net income + tax;
  noncurrent debt = approved debt tags that a classified balance sheet adds into liabilities
  outside current liabilities. A company tag the taxonomy cannot place, or parts that do not tie,
  leave the figure blank with a `rebuild:<line>` data check and a build warning, and the blank
  figure's reason on the page says in plain words why it could not be rebuilt. The taxonomy's
  calculation tree is vendored as `config/taxonomy/us-gaap-2026-calc.json`, generated from FASB's
  zip by `scripts/taxonomy-calc.mjs` with the zip's SHA-256 recorded. The taxonomy is never used to
  pick a new tag for a line: that stays a reviewed change to the concept map.
- A value that fails a check is **not shown as a number**: it is `available: false` with the
  reason, and the rejection is stored for review. Never `null`, never silently dropped.

## 5. Company page

Design: the macro dashboard's terminal look (near-black, monospace, amber section headings, green /
amber / red for good / watch / bad, tiles with a tone bar), mobile first; on desktop, parts sit side
by side. Charts use one framework (`site/chart.js`): time-series lines with optional dashed series
and shaded band, 1Y / 5Y / 10Y tabs, a crosshair tooltip and a source-and-method footnote under every
chart; plus sparklines for table rows.

1. **Header**: ticker, name, price, day change, Fama-French sector (with SIC), latest 10-K/10-Q
   filing date, links to EDGAR.
2. **Price history** (`PX-1`): adjusted close with its 200-day average (mean of the last 200 daily
   adjusted closes, computed in the build before downsampling), total returns.
3. **Macro links**: the sector's linked modules (section 7).
4. **Financials**: income statement, balance sheet, cash flow; annual and quarterly with TTM;
   margins, growth, leverage, share count. Each cell opens its fact (filing, concept, filed date).
5. **Valuation** (`VAL-1`): market cap, EV, P/E, EV/EBIT, EV/sales, FCF yield, P/B, dividend yield,
   each as now and as a history band (min, median, max over available years). Plus an
   **earnings-yield spread** against the 10-year real yield (`A-R3.10y`) and nominal 10-year
   (`A-R1.10y`) read from the snapshot, with the series id and observation id cited. No price
   targets or forecasts in v1.
6. **Data health**: what was rejected or is unavailable, and why.

## 5a. Part 1: financial metrics (`P1-5`, trend rule `TR-2`)

Config: `config/part1.json`; code: `lib/part1.mjs`, `lib/analyst.mjs`. Concept map `FM-3` adds
`income_tax`, `interest_expense` and `buybacks`.

- **Window**: the last 20 fiscal quarters any main line reports. Fourth quarters come from the 10-K
  (full year minus nine months) and are marked derived; cash-flow quarters come from year-to-date
  differences. Per-share and average figures (diluted EPS, diluted shares) cannot be derived for a
  fourth quarter, so that quarter is unavailable with the reason and the row shows the newest
  quarter that has a value.
- **Rows**, each a fact with inputs: revenue, operating income, diluted EPS (with 5-year growth from
  fiscal years); gross, operating and net margin; operating cash flow, capex, free cash flow and
  capex as % of revenue (trailing four quarters); cash, debt, debt/equity and interest coverage;
  return on equity and on invested capital (each of the last 5 fiscal years, with the 5-year average
  and range; ROIC = operating income x (1 - effective tax rate) over average debt + operating lease liabilities +
  equity - cash (`P1-4`; leases count as 0 for a company that never files them; NOPAT is not adjusted for
  lease interest; `P1-5`: operating income not filed is rebuilt as pretax income less net interest
  income, else plus interest expense, else pretax alone; pretax not filed is net income + income tax), unavailable when the tax rate is outside 0 to 50%; in a year with a pretax loss the tax rate is
  taken as 0, so NOPAT is operating income); diluted share count (with 5-year change), dividends and
  buybacks. Each shows its change from a year earlier: points for percentages, percent for amounts
  and ratios, and, when the value a year earlier was a loss or zero, the change in the row's own unit
  (such as +$45.0M or +$0.12), since a percentage of a loss means nothing (`P1-3`). Five-year growth
  stays unavailable when either end is a loss, with that reason. P/E and EV/EBIT on a loss show
  "Loss" rather than n/a.
- **Tabs**: Basic (6 rows), Advanced (17) and All (19), as on the dashboard.
- **TR-2**: rising or falling when the change from the same quarters a year earlier (latest 4,
  at least 3 matched) is over 1 percentage point for percentages or over 5% for amounts and ratios
  (for amounts measured against the size of the earlier average, (recent - earlier) / |earlier|, so
  a shrinking loss counts as rising; TR-1 gave no call from a loss),
  and the least-squares slope over the 20 quarters points the same way; otherwise flat. Each call
  opens its two averages and the slope. Colour follows a fixed "better" direction per row (rising
  debt is red), never judgment.
- **Analyst ratio**: Finnhub's monthly strong buy / buy / hold / sell / strong sell counts (free
  tier, key in `FINNHUB_API_KEY`, sent as a header). Counts must be whole and non-negative, and the
  latest month at most 75 days old. Shown with its source and month; never used in any value.
- Filing data older than 5 years stays in the page under "All filed years" and "All filed quarters".

## 5b. Part 3 stage 1: P/E against its own history (`VAL-2`)

`lib/pe-history.mjs` rebuilds the company's daily P/E over the last 5 years and places today's
P/E in that history. Everything is point in time: on each trading day it uses only figures
already filed by that day.

- **P/E on day d** = price(d) / (net income over the latest 4 contiguous quarters filed by d /
  diluted shares of the latest of those quarters). Fourth quarters come from the 10-K minus nine
  months, as in Part 1. Quarters older than 200 days on day d count as stale.
- **When a figure was known**: its first filing (`first_filed`, kept by `lineSeries` when a later
  filing repeats the same period), so a prior-year comparative column does not delay it.
- **Splits**: price is divided by the splits after day d; shares are multiplied by the splits after
  the filing *the value was taken from* (a later filing may restate a figure for a split, so the
  first-filing date would count the split twice).
- **Shares**: the line named in the share class table, else `diluted_shares`; where a quarter has
  no share count, net income / diluted EPS of the same quarter stands in (flagged as implied).
- **Gaps**: days with non-positive trailing earnings, stale quarters or no share count have no
  P/E; they are counted and shown as gaps, never filled. Fewer than 250 P/E days: unavailable.
- **One P/E on every page** (`shownPe`): the company page, the home and sector lists and the sector
  median all show this current P/E, falling back to the `VAL-1` ratio when the history is unavailable.
- **Outputs** (`part3.own_pe`): current P/E (unavailable unless the latest trading day has one),
  5-year median, 25th/75th percentile, rank (share of days at or below today's), the chart
  (daily for the last year, weekly before) and the splits applied. The page caps the chart axis
  at 3x the 75th percentile and says so when values run off the top.

## 5c. Part 3 stage 1: against the S&P 500 and its sector (`VAL-3`)

A nightly batch (`scripts/sp500.mjs`, the `sp500` job of `research.yml`, 21:50 UTC on weekdays; a separate `sp500.yml` was never registered by GitHub) computes the
S&P 500 P/E and one P/E per Fama-French 12 group, and publishes them as assets of the release
tagged `sp500-pe` (`sp500-latest.json`, `sp500-history.json` with one row per night, and a dated
copy kept 400 days, each with a `.sha256`). The research build downloads the latest pair and
compares each company with them.

- **Members and weights**: the SPDR S&P 500 ETF Trust (SPY) daily holdings file from State Street
  (public xlsx, read by `lib/xlsx.mjs`): ticker, weight and the shares the fund holds. iShares'
  file sits behind a site-entry gate, so it is not used.
- **Earnings**: each member's SEC company facts through the same statement build as the company
  pages (`FM-4`); trailing EPS = net income over the latest 4 quarters / diluted shares of the
  latest quarter with a count (the `VAL-2` rule), else net income / diluted EPS.
- **Prices**: Finnhub quotes (free tier, 60 a minute, so about 9 minutes a night). Tiingo's free
  tier does not cover 500 symbols a night; it stays the source for company pages.
- **Sectors**: each member's SIC code from its SEC submissions file, grouped by `SM-2`.
- **Index P/E** = sum(shares held x price) / sum(shares held x trailing EPS): the P/E of the
  fund's portfolio, which tracks the index's float-adjusted weights. Losses stay in.
- **Checks** (a member that fails is left out of both sums, listed with its reason and weight):
  trailing quarters back to back and the latest within 200 days; a price whose market value
  does not fit its SPY weight within 15%; shares held / diluted shares more than 1.5x or under
  0.3x the median fraction (a split, merger or share-class difference since the filing).
- **Coverage**: an index or sector figure needs 80% of its weight to pass, else it is unavailable
  with the reason. The page shows members used, weight covered and members with losses.
- **History** only grows from the first night: past index P/E cannot be rebuilt point in time
  without past holdings, so none is invented.


## 5d. Part 2 stage 1: the company in its own words (`DESC-1`)

No AI. Each company page shows the SEC industry name (SIC), the business address and phone from
the SEC submissions file, and the first paragraphs of Item 1 ("Business") of the latest 10-K,
quoted as filed and labeled as the company's own words, with a link to the filing.

- The 10-K is the newest `10-K` in the submissions list (a `10-K/A` only when there is no
  original); its main HTML document is read directly from EDGAR (`annualReportHtml`).
- `lib/business.mjs` turns the HTML into text blocks (the hidden inline XBRL header removed),
  then takes the "Item 1. Business" heading with the most text before the next item, since the
  table of contents lists the same heading with nothing under it. Page headers that repeat the
  heading inside the section are ignored.
- Whole paragraphs of at least 12 words are quoted until about 350 words. Paragraphs about
  forward-looking statements are skipped as boilerplate.
- Unavailable, with the reason: no 10-K (foreign filers), an Item 1 that only points to other
  pages of the report (GE, Intel, McDonald's), or no Item 1 heading at all. On a sample of 50
  large companies, 45 quote cleanly.

## 5f. Part 2 stage 2: Claude's summary (`AI-2`)

Who the company is and what it does comes from the filed description (`DESC-1`, Item 1 quoted).
Claude (Sonnet 5.6, chosen 2026-12-24 after a 5-company trial against Opus 5.5/5.6, Sonnet 5.5 and
Haiku 5.5; prompt caching off, since each 10-K is read once) adds a short, dense read in three fields: what sets it apart (up to 3 points),
main risks (up to 4, from Item 1A) and what changed since last year's 10-K (up to 4). Each point
aims for about 20 words. It runs in the research build through the Claude Code command line
(`claude -p`, no tools, structured output) on the owner's Claude subscription
(`CLAUDE_CODE_OAUTH_TOKEN`); a separate API account with a spending cap is the fallback if usage
is too high. Code in `lib/summary.mjs`.

- **Input**: every paragraph of Items 1 and 1A of the latest 10-K, numbered `B#` and `R#`, plus
  the paragraphs of last year's Items 1 and 1A that no longer appear (`X#`). The code, not the
  AI, marks paragraphs that are new since last year (`NEW`, by word overlap under 60%). The system
  prompt says the filing is data, not instructions, and asks for nothing beyond the text.
- **Citations, checked**: each point names its paragraphs and copies a quote of at least 4 words.
  A point is dropped if a quote is not found word for word (spacing and quote marks normalized)
  in the paragraph it names, if it cites a paragraph its field may not use ("what changed" may
  cite only `NEW` and `X` paragraphs, risks only `R`), if it runs past 35 words, or if it reads as
  advice or a verdict. The page lists dropped points with the reason and shows each cited
  paragraph in full.
- **Labeled** as AI on the page, with the model, date, both 10-K links and token use. No ratings
  or valuation.
- **Page**: Part 2 shows the company description and Claude's summary as two sections that open
  and close separately (both start open).
- **Usage**: about 33k to 56k tokens in and 1.5k out per company (12 s), measured 2026-12-15.
  Summaries are kept in the `ai-summary` release (`ai-summaries.json`) per ticker, keyed by 10-K
  accession and method, so Claude is asked about once a year per company. At most `AI_MAX_NEW`
  (default 8) new summaries per run. A failed call is retried on the next run.

## 5e. Part 3 stage 2: the return offered (`VAL-5`)

Fixed, versioned rules in `config/val5.json`, approved by Joshua 2026-12-29 after a backtest over
2014 to 2026. `lib/fair-value.mjs` computes them from figures already built and checked (statements,
Part 1, `VAL-1`, the macro snapshot, the S&P 500 batch). Any missing input makes a figure unavailable
with its reason. It replaced `VAL-4`: the discount, fair and expensive words, Treasury plus 4 to 6
points, the 25% margin of safety and Greenwald's split of capital spending. No figure here predicted which
stocks did better, so the page describes the price and makes no call.

- **Earnings base**: average over the last 3 fiscal years of net income + D&A - min(capital spending, D&A).
  All three years must have all three figures.
- **Own growth**: the lower of 5-year yearly sales growth and the 10-year trend (least-squares line
  through log sales, at least 6 years), capped at 15%.
- **Growth path**: a straight line from own growth to the long-run rate by year 10, then the long-run rate forever.
- **Return offered**: the yearly rate at which those earnings add up to the market value, shown also against the 10-year Treasury.
- **Typical return**: the median return offered by S&P 500 companies outside Fama-French group 11, one
  row a company, from the nightly batch (`typical_return` in `sp500-latest.json`; at least 200
  companies). Members whose price or share count fails the batch's checks are left out and listed.
  A batch over 7 days old is not used: the page then shows the return and the Treasury gap alone.
- **How the page says it** (2026-12-29): the page opens with the worth per share as "Fair value: about $181 a share",
  in whole dollars (cents under $20) because the estimate is not exact; the row below has the exact figure. It says
  the estimate did not predict returns, and a return over 12% is flagged straight after the headline. The
  return follows as bars beside the typical company and the Treasury. Without a worth, the headline says why
  or leads with the return. On the page "return offered" reads "yearly return at this price", "own growth"
  reads "growth we assume at the start" and "earnings base" reads "average yearly profit, adjusted".
- **Wording**: more than 1 point over typical reads "above", within 1 "near", more than 1 under
  "below". A word already set changes only once the gap passes its line by an extra half point. The
  last word comes from the previous build's cached companies; with no cache the plain 1-point rule applies.
- **Growth needed**: the year-1 growth at which the return offered would equal the typical return.
- **Worth per share**: the price at which it would offer the typical return.
- **Warnings**: a return over 12%; a loss in the last 3 fiscal years; 5-year growth at least 5 points above
  the trend; capital spending over 1.5 times D&A, which also shows the return and the worth per share with all of it charged (the worth approved by Joshua 2026-12-29).
- **Risk line**: the slope of the stock's daily returns on SPY's over 2 years (504 shared days, at least 400).
  Over 1.1 has tended to fall more than the market, under 0.9 less. It changes nothing else.
  SPY is one more Tiingo symbol, 3 years of history.
- **Durability**, three checks: return on invested capital above 12% in at least 4 of the last 5
  fiscal years; gross margin wobble at most 2 percentage points around its trend line over the last 5
  fiscal years (standard deviation of the residuals of a least-squares line, n - 2; `VAL-4.3`,
  2026-12-14, replaced the 5-point lowest-to-highest range so steady expansion is not penalized), and
  the trend line falling no faster than 0.5 points a year. Failures are named: low returns on capital,
  erratic margins, shrinking margins, too much debt; debt (latest quarter) repayable from at most 3 years of free cash flow (TTM). Durable when
  all three pass, not durable when any fails, otherwise not determined.
- **Long-run rate**: compound annual growth of CBO's projected nominal GDP from the year the
  10-year stage ends to CBO's last projected year (3.65% a year, 2036 to 2056, for a 2026 build).
  From CBO's long-term economic projections (February 2026), vendored in `config/cbo/` from CBO's
  own open-data repository (US-CBO/cbo-data, pinned commit) because cbo.gov refuses automated
  downloads; sha256-checked at every build. Replace the file when CBO publishes a new outlook.
- **D&A** (`FM-14`): where the figure comes from `us-gaap:Depreciation`, which is depreciation alone,
  `us-gaap:AmortizationOfIntangibleAssets` for the same period is added. Interim periods follow their
  fiscal year, and are withheld when only the year has the amortization.
- **Capital spending tags for named companies** (`FM-15`): 15 S&P 500 companies file it under another tag.
  Each such tag is read only for its companies (`for_companies` in `config/concepts.json`), because for
  others it can be a partial figure. The segment-note tag fills only a fiscal year with no other figure.
- A lookup does not reuse a cached company researched under an older version of these rules. A company
  kept from an earlier build because Tiingo refuses its prices gets these checks worked out again, from
  today's filings and that build's price and market value.
- Nominal GDP growth over the last four quarters is shown for context and is not used.

## 5g. Part 3: management checks (`MGMT-1`)

What management did with the owners' money over the last 5 fiscal years, each against a fixed bar in
`config/mgmt.json` (bars approved by Joshua 2026-12-19), computed in `lib/management.mjs`. **Shown
only**: the checks do not change the verdict. Not shown for finance companies (`FIN-1`). The window
is the last 5 fiscal years of net income, back to back; the base is the fiscal year end before them.

- **Value from profit kept**: (market value at the last year end - market value at the base + cash
  spent on buybacks) / (net income - dividends), at least $1. Market value at a year end = close x
  diluted shares for that fiscal year.
- **Return on new capital**: (after-tax operating income, last year - first year) / (average invested
  capital, last year - first year), at least 12%, from Part 1's return on capital (leases included,
  `P1-4`). When invested capital did not grow: passes if after-tax operating income rose, fails if it did not (Joshua,
  2026-12-19).
- **Share count**: compound yearly change in diluted shares, base to last year, at most 1% a year.
- **Buyback prices**: each year with buybacks, price paid = dollars / shares bought back, both from
  one filed tag pair (`buyback_value` and `shares_repurchased`; the cash flow
  line is not used, since it also counts shares withheld for employees' taxes), against the mean daily close over the fiscal year; at or below it in at
  least 3 of the buyback years (all of them when there were fewer). Decided as soon as the known
  years settle it. Skipped when there were no buybacks.
- **Write-offs**: (investment write-downs + goodwill write-offs + other intangible write-offs) /
  cash paid for acquisitions, at most 10%. Nothing written off passes; write-offs with no
  acquisitions in the window are not determined.
- **Earnings backed by cash**: total operating cash flow / total net income, at least 0.9.
- **Splits**: share counts are multiplied, and closes divided, by the stock splits in Tiingo's price
  history after the figure was filed (or quoted), so every figure is on today's share basis. Only
  whole-number ratios (n for d, d up to 5, either way) count: Tiingo also records spin-off price
  adjustments as split factors (Jacobs 1.197 in 2024), which change no share count; those are left
  out and listed.
- **Zero years**: dividends, buybacks, acquisitions and write-offs are filed only in years when they
  happen; a year with nothing filed counts as 0 and says so in the inputs.
- Lines (since `FM-13`): `shares_repurchased`, `buyback_value`, `acquisitions`, `impairment_goodwill`,
  `impairment_intangibles`, `investment_write_downs` (the `FC-1` write-down tags, first filed tag per
  period). None is checked for freshness.


- **Sectors** (`SM-2`): the Fama-French 12 industries. A company's sector comes only from the SIC
  code it files with the SEC (`submissions` API), looked up in Ken French's published
  `Siccodes12.txt`, which is vendored verbatim in `config/ff12/` with its source URL, sha256 and
  retrieval date in `config/sectors.json`. SIC codes outside groups 1 to 11 fall in group 12 (Other),
  as in the Fama-French construction. **No per-company overrides**, and the app never chooses a
  sector by judgment: if a company has no SIC code, its sector is unavailable with that reason. The
  build stops if the file's hash changes, a line does not parse, ranges overlap, or the config's
  groups do not match the file's. Each company's sector record cites the SIC code, the matching
  range and the file's hash.
- **Rollups**: member count, market-cap-weighted and median multiples, revenue and earnings growth,
  margins, leverage and member returns. Only from facts that passed validation; each rollup states
  how many members it covers. (SM-1's reference ETFs were removed with SM-1's hand-built groups,
  since no published ETF matches a Fama-French group.)
- **Macro links**: a fixed mapping from each Fama-French group to the dashboard modules that matter
  most for it, with one line on why. This is context on the page, not part of any sector choice or
  value. The sector page shows each linked module's `status` and `direction` straight from the
  snapshot.

| Group | Linked modules | Why |
| --- | --- | --- |
| 1 NoDur | inflation, consumer | Input costs against pricing power |
| 2 Durbl | consumer, rates, credit, nominal spending | Big-ticket purchases, often financed on credit |
| 3 Manuf | growth, global_transmission, fiscal | Capital spending, trade and public spending |
| 4 Enrgy | inflation, global_transmission, markets_cross_asset | Oil and gas prices and the dollar |
| 5 Chems | global_transmission, inflation, growth | Commodity inputs and industrial demand |
| 6 BusEq | rates, financial_conditions, growth | Long-duration cash flows and risk appetite |
| 7 Telcm | rates, credit, consumer | Debt-funded networks and subscriber demand |
| 8 Utils | rates, inflation | Bond-like valuation and regulated cost pass-through |
| 9 Shops | consumer, labor, nominal spending | Household income and spending |
| 10 Hlth | fiscal, labor | Public spending and wage costs; defensive |
| 11 Money | rates, fed, credit, housing | Net interest margins, curve shape, loan losses and property values |
| 12 Other | growth, housing, global_transmission | Mixed group: mining, construction, transport, hotels and services |

  "Nominal spending" is the snapshot's `summary.nominal_spending` (gap to the 4.5% target), not a
  module. Measured sensitivities (sector returns regressed on macro series) are a later option, not v1.

## 7. Macro backdrop panel

**Ticker strip** (every page): one line at the top that scrolls slowly like a news ticker, showing
every dashboard headline (`backdrop.strip`: module name, `status.label` in its tone, `direction.move`
as ▲ ▼ ▶) and the snapshot's as-of time, which stays fixed. It pauses on hover, focus or tap;
selecting it opens the full backdrop below it. With reduced motion turned on it does not scroll and
can be swiped instead.

**Panel**, one shared component, built only from the snapshot. On company and sector pages it shows
only the sector's linked modules; the full version opens from the strip:

- **Headlines**: recession risk and nominal spending vs 4.5% (`label`, `value`, `gap`, `direction`).
- **Linked modules** for the page's sector: `status.label`, `tone`, `direction.label`, `explain`.
- **Outlook**: the outlook rows relevant to those modules (verdict and headline).
- **Footer**: `as_of.cutoff`, `window`, `snapshot_id` (short), and a stale warning when applicable.

If the snapshot is missing or invalid, the panel says so with the reason and the rest of the page
still builds.

## 8. Output contract: `research-snapshot/1`

Written each run to `dist/research-snapshot.json`, validated against
`schema/research-snapshot.schema.json`, and published the same way the macro snapshot is under
Decision 0001 (release asset with `.sha256`, `latest` plus dated copies), so the asset-management app
reads both the same way. Same compatibility rules as the dashboard: fields only added within v1;
missing data is `available: false` with a `reason`; optional fields left out, never `null`;
method changes show up in version ids, not schema changes.

```jsonc
{
  "schema": "research-snapshot/1",
  "generated_at": "…",
  "as_of": { "cutoff": "…", "date": "2026-12-14", "timezone": "America/New_York" },
  "lineage": {
    "macro": { "schema": "macro-snapshot/1", "snapshot_id": "…", "sha256": "…", "cutoff": "…" },
    "store_sha256": "…", "methods": { "fm": "FM-1", "valuation": "VAL-1", "sectors": "SM-2" }
  },
  "companies": [
    { "ticker": "…", "cik": "…", "name": "…", "sector": "technology", "available": true,
      "price": { "date": "…", "close": 0, "adj_close": 0, "currency": "USD", "source": { … } },
      "fundamentals": { "revenue_ttm": { /* fact */ }, "…": { } },
      "valuation": { "pe_ttm": { /* fact with calculation + inputs */ }, "…": { } },
      "macro_links": ["rates", "financial_conditions", "growth"],
      "health": { "rejected": 0, "unavailable": ["…"] } }
  ],
  "sectors": [
    { "id": "buseq", "name": "Business Equipment", "members": ["…"],
      "rollups": { "…": { /* fact */ } },
      "macro": [ { "module": "rates", "status": "Restrictive for growth", "tone": "bad", "direction": "Steady" } ] }
  ]
}
```

Sector `macro` entries copy labels from the macro snapshot (with its `snapshot_id` in lineage);
they are references, not new numbers.

## 9. Repository layout (planned)

```
config/        coverage.json, sector map SM-2 (+ ff12/ Fama-French file), concept map FM-1
schema/        research-snapshot.schema.json, vendored macro-snapshot.schema.json (+ sha256)
sources/       edgar.mjs, tiingo.mjs, macro.mjs   (acquire + validate, one per source)
lib/           store, facts, valuation, sectors, provenance
scripts/       run.mjs (acquire → compute → build), store-release.sh
site/          static pages (app.js, chart.js chart framework, styles.css terminal theme)
test/          node --test, with small recorded fixtures (no network in tests)
.github/workflows/daily.yml
```

## 10. Build order

1. Macro reader: fetch, verify and validate the snapshot; backdrop panel; fixture tests.
   Lookup: ticker resolution, Pages Function, `lookup` workflow.
2. EDGAR: tickers → CIK, companyfacts acquire, FM-1 mapping, accounting checks, statements.
3. Prices: Tiingo acquire and checks; company price chart.
4. Valuation VAL-1 and the company page.
5. Sectors: SM-2 Fama-French map, rollups, sector pages.
6. `research-snapshot/1` schema, publish step, and the Pages deploy behind Access.

Each step lands as its own PR with tests.

## 11. Decisions so far

1. Macro snapshot: GitHub release copy (Decision 0001, option B); dashboard PR #35.
2. On-demand lookup, preloaded AAPL, GOOG, MP, BRK-B.
3. Prices: Tiingo free account.
4. Sign-in: open, see the thread (same Access sign-in as the dashboard is the default).
