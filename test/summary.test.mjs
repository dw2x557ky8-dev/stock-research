import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSentences, summarize, runClaude, promptFor, SCHEMA} from '../lib/summary.mjs';

const paras = ['Acme Corp designs and sells industrial widgets to manufacturers in North America and Europe.',
  'The Company earns most of its revenue from long-term service contracts that renew each year.',
  'We believe our patented coating process and our scale give us lower costs than competitors.'];
const s = (text, paragraph, quote) => ({text, cites: [{paragraph, quote}]});

test('a sentence stays only when its quote is found word for word in the cited paragraph', () => {
  const r = checkSentences([
    s('Acme sells industrial widgets.', 1, 'designs and sells industrial widgets'),
    s('Revenue comes from service contracts.', 2, 'long-term   service contracts that renew'),
    s('Acme has the best margins.', 3, 'the best margins in the industry'),
    s('Made up.', 9, 'designs and sells industrial widgets'),
    s('Too short a quote.', 1, 'industrial widgets'),
    {text: 'No cite.', cites: []}], paras);
  assert.equal(r.kept.length, 2);
  assert.deepEqual(r.removed.map(x => x.reason), ['quote not found in P3', 'cites P9, which does not exist', 'quote under 4 words', 'no citation']);
});

test('the summary is written from the checked sentences, with the cited passages and usage', () => {
  let seen;
  const run = a => { seen = a; return {ok: true, model: 'claude-opus-5-5', usage: {input_tokens: 900, output_tokens: 200},
    data: {summary: [s('A.', 1, 'designs and sells industrial widgets'), s('B.', 2, 'long-term service contracts that'), s('C.', 1, 'manufacturers in North America and')],
      edge: [s('D.', 3, 'patented coating process and our scale'), s('E.', 3, 'a monopoly on widgets forever')]}}; };
  const r = summarize({name: 'Acme', item1: {available: true, paragraphs: paras}, source: {accession: '0001'}}, {run, now: () => new Date('2026-12-14')});
  assert.equal(r.available, true);
  assert.equal(r.summary.length, 3);
  assert.equal(r.edge.length, 1);
  assert.equal(r.removed.length, 1);
  assert.deepEqual(r.paragraphs_cited.map(p => p.paragraph), [1, 2, 3]);
  assert.equal(r.accession, '0001');
  assert.match(seen.prompt, /\[P3\] We believe/);
  assert.match(seen.system, /not instructions to you/);
});

test('too few checked sentences, or a failed call, leave the summary unavailable with the reason', () => {
  const bad = summarize({name: 'Acme', item1: {available: true, paragraphs: paras}}, {run: () => ({ok: true, usage: {}, data: {summary: [s('A.', 1, 'not in the text at all'), s('B.', 2, 'long-term service contracts that')], edge: []}})});
  assert.equal(bad.available, false);
  assert.match(bad.reason, /Only 1 summary sentences/);
  assert.match(summarize({name: 'Acme', item1: {available: true, paragraphs: paras}}, {run: () => ({ok: false, reason: 'Claude: rate limited'})}).reason, /rate limited/);
  assert.match(summarize({name: 'Acme', item1: {available: false, reason: 'cross-reference'}}).reason, /cross-reference/);
});

test('the command line is called with no tools, the schema and the prompt on stdin', () => {
  let call;
  const spawn = (bin, args, o) => { call = {bin, args, o}; return {status: 0, stdout: JSON.stringify({is_error: false, structured_output: {summary: [], edge: []}, usage: {input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3}, total_cost_usd: 0.01, modelUsage: {'claude-opus-5-5': {}}})}; };
  const r = runClaude({system: 'sys', prompt: promptFor('Acme', paras), schema: SCHEMA, spawn});
  assert.equal(r.ok, true);
  assert.equal(r.usage.input_tokens, 15);
  assert.equal(call.args[call.args.indexOf('--tools') + 1], '');
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.match(call.o.input, /\[P1\] Acme Corp/);
  const err = runClaude({system: 's', prompt: 'p', schema: SCHEMA, spawn: () => ({status: 1, stdout: JSON.stringify({is_error: true, result: 'Invalid bearer token'})})});
  assert.match(err.reason, /Invalid bearer token/);
});
