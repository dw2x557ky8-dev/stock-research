import test from 'node:test';
import assert from 'node:assert/strict';
import {lookupState} from '../functions/api/lookup.js';

const run = (id, title, status, conclusion, created_at) => ({id, display_title: title, status, conclusion, created_at, html_url: `u${id}`, updated_at: created_at});

test('a queued lookup behind the daily build says what it waits for', () => {
  const runs = [run(3, 'lookup DHI', 'queued', null, '2026-12-15T01:52:58Z'), run(2, 'daily build', 'in_progress', null, '2026-12-15T01:50:00Z')];
  assert.deepEqual({...lookupState(runs, 'DHI'), started_at: undefined}, {state: 'queued', url: 'u3', created_at: '2026-12-15T01:52:58Z', started_at: undefined, waiting_for: 'daily build'});
});

test('a cancelled duplicate does not hide the run that finished', () => {
  const runs = [run(5, 'lookup DHI', 'completed', 'cancelled', '2026-12-15T01:52:42Z'), run(4, 'lookup DHI', 'completed', 'success', '2026-12-15T01:51:53Z')];
  assert.equal(lookupState(runs, 'DHI').state, 'done');
  assert.equal(lookupState(runs, 'DH').state, 'none');
});

test('a failed run is reported, and runs from before a retry are ignored', () => {
  const runs = [run(6, 'lookup XYZ', 'completed', 'failure', '2026-12-15T02:00:00Z')];
  assert.equal(lookupState(runs, 'XYZ').state, 'failed');
  assert.equal(lookupState(runs, 'XYZ', Date.parse('2026-12-15T03:00:00Z')).state, 'starting');
});
