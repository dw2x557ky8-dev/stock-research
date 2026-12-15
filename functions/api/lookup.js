// /api/lookup: research a company that is not tracked yet.
//   POST {ticker}      start the research workflow, unless a lookup of that ticker is already queued or running
//   GET  ?ticker=XYZ[&since=ms]  where the newest lookup of that ticker stands, read from GitHub Actions
// The work itself runs on GitHub Actions, not in the browser: once started, it finishes and
// publishes the site whether or not the page stays open.
// Runs as a Cloudflare Pages Function behind the same Cloudflare Access sign-in as the site.
// Needs the Pages secret LOOKUP_DISPATCH_TOKEN: a fine-grained GitHub token limited to the
// stock-research repository with "Actions: read and write".
const REPO = 'dw2x557ky8-dev/stock-research';
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
const TICKER = /^[A-Z0-9][A-Z0-9-]{0,9}$/;

const gh = (env, path, init = {}) => fetch(`https://api.github.com/repos/${env.LOOKUP_REPO ?? REPO}/actions/${path}`, {...init,
  headers: {authorization: `Bearer ${env.LOOKUP_DISPATCH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'stock-research-lookup'}});

// Recent runs of the research workflow, newest first. The workflow names a lookup run "lookup TICKER".
async function recentRuns(env) {
  const r = await gh(env, 'workflows/research.yml/runs?per_page=40');
  if (!r.ok) throw Error(`GitHub answered ${r.status}`);
  return (await r.json()).workflow_runs ?? [];
}

// One lookup's state from its runs. A newer dispatch cancels a queued older one (the workflow's
// concurrency group), so cancelled runs only count when nothing newer exists.
// since: ignore runs created before it (a just-started run takes a few seconds to show up, and
// until then an older finished run must not be mistaken for it).
export function lookupState(runs, ticker, since) {
  const mine = runs.filter(r => r.display_title === `lookup ${ticker}` && (!since || Date.parse(r.created_at) >= since - 10e3));
  const active = mine.find(r => r.status !== 'completed');
  if (active) {
    // Queued behind another build (the daily one, or another lookup) that is running now.
    const blocker = runs.find(r => r.id !== active.id && r.status === 'in_progress');
    const state = active.status === 'in_progress' ? 'running' : 'queued';
    return {state, url: active.html_url, created_at: active.created_at, started_at: active.run_started_at ?? active.created_at,
      waiting_for: state === 'queued' && blocker ? blocker.display_title : undefined};
  }
  const last = mine.find(r => r.conclusion !== 'cancelled') ?? mine[0];
  if (!last) return {state: since ? 'starting' : 'none'};
  return {state: last.conclusion === 'success' ? 'done' : 'failed', conclusion: last.conclusion, url: last.html_url, finished_at: last.updated_at};
}

const tickerOf = s => String(s ?? '').trim().toUpperCase();

export async function onRequestGet({request, env}) {
  const q = new URL(request.url).searchParams, ticker = tickerOf(q.get('ticker')), since = Number(q.get('since')) || undefined;
  if (!TICKER.test(ticker)) return json({error: 'Not a ticker'}, 400);
  if (!env.LOOKUP_DISPATCH_TOKEN) return json({error: 'Lookup is not set up yet (LOOKUP_DISPATCH_TOKEN is missing)'}, 503);
  try { return json({ticker, ...lookupState(await recentRuns(env), ticker, since)}); }
  catch (e) { return json({error: e.message}, 502); }
}

export async function onRequestPost({request, env}) {
  let ticker;
  try { ticker = tickerOf((await request.json()).ticker); } catch { return json({error: 'Send {"ticker": "..."}'}, 400); }
  if (!TICKER.test(ticker)) return json({error: 'Not a ticker'}, 400);
  if (!env.LOOKUP_DISPATCH_TOKEN) return json({error: 'Lookup is not set up yet (LOOKUP_DISPATCH_TOKEN is missing)'}, 503);
  // Never start a second run for a ticker that is already on its way: each run re-reads every
  // tracked company, so duplicates waste the Tiingo price allowance.
  try {
    const s = lookupState(await recentRuns(env), ticker);
    if (s.state === 'queued' || s.state === 'running') return json({started: true, already: true, ticker, since: Date.parse(s.created_at), ...s}, 202);
  } catch { /* cannot see runs: start one anyway */ }
  const since = Date.now();
  const r = await gh(env, 'workflows/research.yml/dispatches', {method: 'POST', body: JSON.stringify({ref: 'main', inputs: {ticker}})});
  if (r.status !== 204) return json({error: `GitHub answered ${r.status}`}, 502);
  return json({started: true, ticker, since}, 202);
}
