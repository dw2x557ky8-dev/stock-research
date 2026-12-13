// POST /api/lookup {ticker}: start the research workflow for a company that is not tracked yet.
// Runs as a Cloudflare Pages Function behind the same Cloudflare Access sign-in as the site.
// Needs the Pages secret LOOKUP_DISPATCH_TOKEN: a fine-grained GitHub token limited to the
// stock-research repository with "Actions: read and write".
const REPO = 'dw2x557ky8-dev/stock-research';
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

export async function onRequestPost({request, env}) {
  let ticker;
  try { ticker = String((await request.json()).ticker ?? '').trim().toUpperCase(); } catch { return json({error: 'Send {"ticker": "..."}'}, 400); }
  if (!/^[A-Z0-9][A-Z0-9-]{0,9}$/.test(ticker)) return json({error: 'Not a ticker'}, 400);
  if (!env.LOOKUP_DISPATCH_TOKEN) return json({error: 'Lookup is not set up yet (LOOKUP_DISPATCH_TOKEN is missing)'}, 503);
  const r = await fetch(`https://api.github.com/repos/${env.LOOKUP_REPO ?? REPO}/actions/workflows/research.yml/dispatches`, {
    method: 'POST',
    headers: {authorization: `Bearer ${env.LOOKUP_DISPATCH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'stock-research-lookup'},
    body: JSON.stringify({ref: 'main', inputs: {ticker}}),
  });
  if (r.status !== 204) return json({error: `GitHub answered ${r.status}`}, 502);
  return json({started: true, ticker}, 202);
}
