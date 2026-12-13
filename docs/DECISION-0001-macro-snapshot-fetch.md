# Decision 0001: How the research app gets the macro snapshot

Status: **accepted** (2026-12-13): option B. Dashboard side: macro-dashboard PR #35.

## Question

The macro dashboard publishes `snapshot.json` (`macro-snapshot/1`, about 60 KB) on every build. Its
site is Cloudflare Pages behind Cloudflare Access (email one-time PIN). The research app needs that
file in its own builds, which run in GitHub Actions. How should it fetch it?

## What the dashboard does today (checked in `macro-dashboard`, Dec 2026)

- Builds run in `.github/workflows/twice-daily.yml`: around 07:35 and 12:05 New York, plus a
  refresh-and-build every two hours on weekdays. Each build writes `frontend/dist/snapshot.json`,
  pinned by SHA-256 in `data-manifest.json`.
- The build uploads `frontend/dist` as an Actions artifact (`dashboard-<date>-<window>`, kept
  **14 days**), then deploys to Cloudflare Pages. The deploy is skipped when the Cloudflare secrets
  are missing.
- The data store's durable copy already lives as **release assets** in the same (private) repo
  (tag `store-data`, `scripts/store-release.sh`), each with a `.sha256` beside it.

## Options

### A. Cloudflare Access service token

The research build calls `https://<dashboard>/snapshot.json` with the `CF-Access-Client-Id` and
`CF-Access-Client-Secret` headers. Setup: create a service token in Cloudflare Zero Trust, add a
policy with action **Service Auth** to the dashboard's Access application (ideally a separate Access
application scoped to the `/snapshot.json` and `/data-manifest.json` paths, so the token cannot open
the rest of the site), and store the two values as secrets in this repo.

| For | Against |
| --- | --- |
| No change to the dashboard repo's code. | Only the **latest** file is reachable. A past research snapshot cannot be re-derived unless this app archives every macro snapshot itself. |
| Reads exactly what a person sees on the site. | Depends on the Cloudflare deploy succeeding; if a deploy fails or is skipped the file goes stale while the build itself was fine. |
| Works from any runner or a Worker. | A second kind of machine credential (with its own expiry) on the site people sign in to. Mis-scoping the policy exposes the whole dashboard. |

### B. Copy published to GitHub (release asset) — **recommended**

The dashboard workflow gets one extra step after a successful build: upload `snapshot.json`, its
`.sha256`, and `data-manifest.json` as assets of a release tag `macro-snapshot` in the (private)
`macro-dashboard` repo, the same pattern `store-data` already uses:

- `snapshot-latest.json` (+ `.sha256`), replaced each build (`gh release upload --clobber`).
- `snapshot-<cutoff UTC>-<window>.json` (+ `.sha256`), immutable, one per build. At most 1,000
  assets per release, so keep morning and noon windows indefinitely and prune `latest`-window copies
  older than about 30 days (or roll the tag monthly).

This app reads them with a **fine-grained personal access token** limited to the `macro-dashboard`
repository, permission *Contents: read-only*, stored here as the secret `MACRO_SNAPSHOT_TOKEN`.

| For | Against |
| --- | --- |
| **History**: every snapshot is kept, so each research snapshot can name the exact macro snapshot behind it (`snapshot_id` + SHA-256) and be rebuilt later. Matches "record where each number came from". | Needs a small (about 15 lines) workflow change in the dashboard repo. This is the dashboard publishing, not this app writing back, so data still flows one way. |
| Independent of the Cloudflare deploy; available the moment the build finishes. | A PAT is tied to Joshua's account and expires; renew it yearly (or switch to a GitHub App later if the suite grows). |
| Everything stays on GitHub, where both apps already build. Cloudflare Access stays for people only. | A second publication point; it must stay byte-identical to the served file (enforced: the asset's SHA-256 must equal `data-manifest.json`'s entry for `snapshot.json`). |

### C. Interim: the existing Actions artifact

Download the dashboard build's artifact through the Actions API with a token that has *Actions: read*
on `macro-dashboard`. No dashboard change at all, but artifacts expire after 14 days and arrive as a
zip of the whole `dist`. Useful only to start development before B is merged.

## Recommendation

**Option B.** It gives point-in-time history, which strict provenance needs, it does not depend on
the Cloudflare deploy, and it keeps a machine credential off the human-facing site. Option C can be
used for the first few days of development. Option A stays available if the app ever needs to read
the served file directly (for example from a Cloudflare Worker), but nothing planned needs that: the
snapshot only changes when the dashboard builds, and the build publishes both copies at once.

## How this app reads it (any option)

1. Download the asset and its `.sha256`; refuse it if the hash does not match.
2. Check `schema == "macro-snapshot/1"`, then validate against a copy of
   `schema/macro-snapshot.schema.json` vendored here with its SHA-256 recorded. Ignore unknown fields.
3. Record `lineage.snapshot_id`, the file SHA-256, `generated_at` and `as_of.cutoff` in this app's
   own lineage.
4. Mark the macro backdrop stale (still shown, with the reason) when `generated_at` is older than
   about three business days. If the snapshot fails any check, the backdrop is
   `available: false` with the reason; company pages still build.

## Setup steps if approved

- **Joshua**: create the fine-grained PAT (repository access: only `macro-dashboard`; Contents:
  read-only; an expiry with a calendar reminder) and add it here as `MACRO_SNAPSHOT_TOKEN`.
- **Dashboard PR**: add the "Publish snapshot copy" step and pruning to `twice-daily.yml`, and a
  line in `docs/SNAPSHOT.md` under "Reading it from another app".
