import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

test('scheduled event refresh preserves manual coverage and public routes cannot trigger upstream requests', async () => {
 const originalFetch = globalThis.fetch;
 const manual = { videoId: 'YLrybIli73I', officialUrl: 'https://plus.nasa.gov/', startsAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() };
 const values = new Map([['nasa-manual-event', manual]]); const writes = []; const calls = [];
 const env = { STREAM_STATE: { get: async key => values.get(key), put: async (key, value) => { writes.push(key); values.set(key, JSON.parse(value)); } } };
 globalThis.fetch = async url => { calls.push(String(url)); return Response.json({ count: 0, next: null, results: [] }); };
 try {
  const pending = [];
  worker.scheduled({}, env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  assert.deepEqual(new Set(writes), new Set(['nasa-iss-live', 'iss-event-catalog-v1']));
  assert.equal(values.get('nasa-manual-event'), manual);
  assert.equal(calls.length, 2);
  const get = await worker.fetch(new Request('https://iss.example/api/events'), env, {});
  assert.equal((await get.json()).status, 'ok');
  const forbidden = await worker.fetch(new Request('https://iss.example/api/events', { method: 'POST' }), env, {});
  assert.equal(forbidden.status, 405);
  const stream = await worker.fetch(new Request('https://iss.example/api/stream'), env, {});
  assert.equal((await stream.json()).manual, true);
  assert.equal(calls.length, 2);
 } finally { globalThis.fetch = originalFetch; }
});
