import test from 'node:test';
import assert from 'node:assert/strict';
import {checkItems, summarize, runClaude, prepare, promptFor, SCHEMA, FIELDS} from '../lib/summary.mjs';

const business = ['Acme Corp designs and sells industrial widgets to manufacturers in North America and Europe.',
  'The Company earns most of its revenue from long-term service contracts that renew each year.',
  'We believe our patented coating process and our scale give us lower costs than competitors.',
  'In 2026 we opened a new plant in Mexico to serve automotive customers in the region.'];
const risks = ['Our three largest customers account for 41% of revenue, and losing one could hurt results.',
  'Steel prices are volatile and we may not be able to pass increases on to customers.'];
const priorBusiness = business.slice(0, 3);
const priorRisks = [risks[0], 'Our debt agreements limit our ability to pay dividends and make acquisitions in some years.'];
const f = k => FIELDS.find(x => x.key === k);
const it = (text, id, quote) => ({text, cites: [{id, quote}]});

test('paragraphs new since last year are marked and removed ones listed, by the code', () => {
  const {paras, hasPrior} = prepare({business, risks, priorBusiness, priorRisks});
  assert.equal(hasPrior, true);
  assert.equal(paras.get('B4').new, true);
  assert.equal(paras.get('B1').new, false);
  assert.equal(paras.get('R2').new, true);
  assert.match(paras.get('X1').text, /debt agreements/);
  const prompt = promptFor('Acme', {paras, hasPrior});
  assert.match(prompt, /\[B4\] NEW In 2026/);
  assert.match(prompt, /\[X1\] Our debt agreements/);
});

test('an item stays only when its quote is found word for word in an allowed paragraph', () => {
  const {paras} = prepare({business, risks, priorBusiness, priorRisks});
  const r = checkItems([
    it('Acme sells industrial widgets.', 'B1', 'designs and sells industrial widgets'),
    it('Steel prices swing and may not pass through to customers in time.', 'R2', 'may not be able to pass increases'),
    it('Three customers are 41% of revenue.', 'R1', 'three largest customers account for'),
    it('Made up.', 'B1', 'the best margins in the industry'),
    it('Unknown id.', 'B9', 'designs and sells industrial widgets'),
    it('Short quote.', 'B1', 'industrial widgets'),
    it('Acme is undervalued given its patents.', 'B3', 'patented coating process and our scale'),
    it('Too long: ' + 'word '.repeat(40), 'B1', 'designs and sells industrial widgets')], paras, f('edge'));
  assert.equal(r.kept.length, 3);
  assert.deepEqual(r.removed.map(x => x.reason), ['quote not found in B1', 'cites B9, which does not exist', 'quote under 4 words', 'reads as a verdict or advice', 'longer than 35 words']);
  assert.equal(checkItems([it('Risk from B.', 'B1', 'designs and sells industrial widgets')], paras, f('risks')).removed[0].reason, 'cites B1, which this field may not use');
  const ch = checkItems([it('New Mexico plant.', 'B4', 'opened a new plant in Mexico'), it('Dividend limits no longer listed.', 'X1', 'limit our ability to pay dividends'),
    it('Not a change.', 'B1', 'designs and sells industrial widgets')], paras, f('changes'));
  assert.equal(ch.kept.length, 2);
  assert.match(ch.removed[0].reason, /may not use/);
});

test('the summary has every field, the cited passages, usage, and notes for empty fields', () => {
  let seen;
  const run = a => { seen = a; return {ok: true, model: 'claude-opus-5-5', usage: {input_tokens: 9000, output_tokens: 700}, data: {
    edge: [it('Patented coating lowers costs.', 'B3', 'patented coating process and our scale')], risks: [],
    changes: [it('A new plant in Mexico.', 'B4', 'opened a new plant in Mexico'), it('Bad.', 'B2', 'not a quote from anywhere')]}}; };
  const r = summarize({name: 'Acme', item1: {available: true, paragraphs: business}, item1a: {available: true, paragraphs: risks},
    prior1: {available: true, paragraphs: priorBusiness}, prior1a: {available: true, paragraphs: priorRisks}, source: {accession: 'A2'}, priorSource: {accession: 'A1'}}, {run, now: () => new Date('2026-12-14')});
  assert.equal(r.available, true);
  assert.deepEqual(r.fields.map(x => x.items.length), [1, 0, 1]);
  assert.deepEqual(r.fields.map(x => x.key), ['edge', 'risks', 'changes']);
  assert.equal(r.method, 'AI-2');
  assert.equal(r.fields[1].note, 'The filing does not say');
  assert.equal(r.removed.length, 1);
  assert.deepEqual(r.passages.map(p => p.id), ['B3', 'B4']);
  assert.equal(r.prior_accession, 'A1');
  assert.equal(r.inputs.removed_paragraphs, 1);
  assert.match(seen.system, /not instructions to you/);
  assert.match(seen.system, /No outside knowledge/);
});

test('without last year\'s 10-K the changes field is empty with the reason; nothing passing the check means unavailable', () => {
  const run = () => ({ok: true, usage: {}, data: {edge: [it('X.', 'B1', 'designs and sells industrial widgets')], risks: [], changes: []}});
  const r = summarize({name: 'Acme', item1: {available: true, paragraphs: business}, item1a: {available: false, reason: 'no heading'}, prior1: {available: false}}, {run});
  assert.equal(r.fields.find(x => x.key === 'changes').note, 'Last year\'s 10-K was not available');
  assert.match(r.fields.find(x => x.key === 'risks').note, /Item 1A not available/);
  const bad = summarize({name: 'Acme', item1: {available: true, paragraphs: business}}, {run: () => ({ok: true, usage: {}, data: {edge: [it('X.', 'B1', 'nothing like the text here')]}})});
  assert.equal(bad.available, false);
  assert.match(summarize({name: 'Acme', item1: {available: true, paragraphs: business}}, {run: () => ({ok: false, reason: 'Claude: rate limited'})}).reason, /rate limited/);
});

test('the command line is called with no tools, the schema and the prompt on stdin', () => {
  let call;
  const spawn = (bin, args, o) => { call = {args, o}; return {status: 0, stdout: JSON.stringify({is_error: false, structured_output: {}, usage: {input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3}, modelUsage: {'claude-opus-5-5': {}}})}; };
  const r = runClaude({system: 'sys', prompt: 'P', schema: SCHEMA, spawn});
  assert.equal(r.ok, true);
  assert.equal(r.usage.input_tokens, 15);
  assert.equal(call.args[call.args.indexOf('--tools') + 1], '');
  assert.equal(call.o.input, 'P');
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'claude-sonnet-5-6');
  assert.equal(call.o.env.DISABLE_PROMPT_CACHING, '1');
  assert.match(runClaude({system: 's', prompt: 'p', schema: SCHEMA, spawn: () => ({status: 1, stdout: JSON.stringify({is_error: true, result: 'Invalid bearer token'})})}).reason, /Invalid bearer token/);
});
