// Macro snapshot reader (docs/DECISION-0001-macro-snapshot-fetch.md).
// The dashboard publishes snapshot.json as assets of the release tagged macro-snapshot in its own
// repository. This module downloads the newest dated copy, checks its SHA-256 and its schema, and
// returns it with the provenance this app records. It never writes anything back.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateSchema} from '../lib/schema.mjs';

export const MACRO_SCHEMA = 'macro-snapshot/1';
export const MACRO_TAG = 'macro-snapshot';
const DATED = /^snapshot-(\d{8}T\d{6}Z)-([a-z]+)\.json$/;
const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// The vendored schema, refused if it no longer matches the hash recorded beside it.
export function macroSchema() {
  const bytes = fs.readFileSync(path.join(root, 'schema/macro-snapshot.schema.json'));
  const pinned = fs.readFileSync(path.join(root, 'schema/macro-snapshot.schema.json.sha256'), 'utf8').split(/\s+/)[0];
  if (sha256(bytes) !== pinned) throw Error('schema/macro-snapshot.schema.json does not match its recorded SHA-256');
  return JSON.parse(bytes);
}

// Check downloaded bytes. Returns {ok:true, snapshot, sha256} or {ok:false, reason}.
export function checkMacroSnapshot(bytes, {expectedSha256} = {}) {
  const digest = sha256(bytes);
  if (expectedSha256 && expectedSha256 !== digest) return {ok: false, reason: `SHA-256 ${digest.slice(0, 12)} does not match the published ${expectedSha256.slice(0, 12)}`};
  let snapshot;
  try { snapshot = JSON.parse(bytes); } catch (e) { return {ok: false, reason: `Not valid JSON: ${e.message}`}; }
  if (snapshot?.schema !== MACRO_SCHEMA) return {ok: false, reason: `Expected schema ${MACRO_SCHEMA}, got ${JSON.stringify(snapshot?.schema)}`};
  const errors = validateSchema(snapshot, macroSchema());
  if (errors.length) return {ok: false, reason: `Fails ${MACRO_SCHEMA} schema: ${errors.slice(0, 3).join('; ')}${errors.length > 3 ? ` (+${errors.length - 3} more)` : ''}`};
  return {ok: true, snapshot, sha256: digest};
}

// Newest dated asset (and its .sha256) from a release's asset list. Dated copies are never
// replaced in place, so reading one cannot race with a build.
export function pickNewest(assets) {
  const names = new Set(assets.map(a => a.name));
  const dated = assets.filter(a => DATED.test(a.name) && names.has(a.name + '.sha256'))
    .sort((a, b) => b.name.localeCompare(a.name));
  if (!dated.length) return null;
  return {json: dated[0], sha: assets.find(a => a.name === dated[0].name + '.sha256')};
}

// Download and check the newest snapshot. Never throws: failures come back as
// {available:false, reason}, so pages still build with the backdrop marked unavailable.
export async function loadMacroSnapshot({repo, token, fetch = globalThis.fetch, now = () => new Date()}) {
  token = String(token ?? '').trim();
  if (!repo || !token) return {available: false, reason: 'MACRO_SNAPSHOT_TOKEN or the dashboard repository is not configured'};
  const api = `https://api.github.com/repos/${repo}`;
  const headers = {authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'stock-research'};
  try {
    const rel = await fetch(`${api}/releases/tags/${MACRO_TAG}`, {headers: {...headers, accept: 'application/vnd.github+json'}});
    if (!rel.ok) return {available: false, reason: `GitHub answered ${rel.status} for the ${MACRO_TAG} release`};
    const pick = pickNewest((await rel.json()).assets ?? []);
    if (!pick) return {available: false, reason: `No dated snapshot copy in the ${MACRO_TAG} release`};
    const get = async a => {
      const r = await fetch(`${api}/releases/assets/${a.id}`, {headers: {...headers, accept: 'application/octet-stream'}});
      if (!r.ok) throw Error(`GitHub answered ${r.status} for ${a.name}`);
      return Buffer.from(await r.arrayBuffer());
    };
    const retrievedAt = now().toISOString();
    const [bytes, shaFile] = [await get(pick.json), await get(pick.sha)];
    const checked = checkMacroSnapshot(bytes, {expectedSha256: shaFile.toString('utf8').split(/\s+/)[0]});
    if (!checked.ok) return {available: false, reason: checked.reason};
    return {available: true, snapshot: checked.snapshot, bytes,
      provenance: provenanceOf(checked.snapshot, checked.sha256, {source: 'github-release', repo, tag: MACRO_TAG, asset: pick.json.name, retrieved_at: retrievedAt})};
  } catch (e) {
    return {available: false, reason: `Could not download the macro snapshot: ${e.message}`};
  }
}

// Read a snapshot from a local file (fixtures, or a copy this app already archived).
export function loadMacroSnapshotFile(file) {
  const bytes = fs.readFileSync(file);
  const checked = checkMacroSnapshot(bytes);
  if (!checked.ok) return {available: false, reason: checked.reason};
  return {available: true, snapshot: checked.snapshot, bytes, provenance: provenanceOf(checked.snapshot, checked.sha256, {source: 'file', asset: path.basename(file)})};
}

function provenanceOf(s, digest, extra) {
  return {schema: s.schema, snapshot_id: s.lineage?.snapshot_id, sha256: digest,
    generated_at: s.generated_at, cutoff: s.as_of.cutoff, window: s.as_of.window, ...extra};
}
