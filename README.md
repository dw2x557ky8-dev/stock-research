# Stock research

Company and sector research set against the macro picture from the
[macro dashboard](https://github.com/dw2x557ky8-dev/macro-dashboard) (`macro-snapshot/1`).
Part of a suite: macro dashboard → this app → asset-management app. Data flows one way.

Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/DECISION-0001-macro-snapshot-fetch.md](docs/DECISION-0001-macro-snapshot-fetch.md).

## How it runs

Everything runs in GitHub Actions (`.github/workflows/research.yml`): daily after the US close, and
whenever the site's lookup box asks for a company that is not tracked yet. Each run fetches SEC
filings and Tiingo prices for the tracked companies (`config/coverage.json`), reads the dashboard's
newest snapshot, checks everything, and publishes:

- the private site (Cloudflare Pages behind Cloudflare Access), and
- `research-snapshot.json` (`research-snapshot/1`, `schema/research-snapshot.schema.json`) as assets
  of the `research-snapshot` release, for the asset-management app.

Every number carries its source (filing accession, concept, filed date; price date; macro series id)
or its formula and inputs. Missing values are `available: false` with a reason, never null.

## Setup (once)

Repository secrets (Settings > Secrets and variables > Actions):

| Secret | What |
| --- | --- |
| `MACRO_SNAPSHOT_TOKEN` | Fine-grained GitHub token: only `macro-dashboard`, Contents read-only |
| `TIINGO_API_KEY` | Tiingo API key (free account) |
| `SEC_USER_AGENT` | Your name and email, for example `Jane Doe jane@example.com` (SEC fair access policy) |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Same kind as the dashboard's; the site deploy is skipped until they exist |

Cloudflare: after the first deploy creates the `stock-research` Pages project, add a Cloudflare
Access application for its domain with the same email policy as the dashboard, and add the Pages
secret `LOOKUP_DISPATCH_TOKEN`: a fine-grained GitHub token for only this repository with
*Actions: read and write* (it lets the lookup box start a build).

## Develop

```
npm test                                   # node --test, no network
node scripts/run.mjs --fixture --out dist  # offline build from test fixtures (synthetic company)
```
