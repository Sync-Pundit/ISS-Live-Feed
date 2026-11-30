import test from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS_KEY, normalizeEvent, onRequestGet, publicSnapshot, refreshIssEvents } from '../functions/api/events.js';
import { broadcastState, filterEvents, formatEventTime, safePublicUrl, youtubeVideoId } from '../assets/js/event-model.js';

const now = Date.parse('2026-11-29T16:00:00Z');
const checkedAt = new Date(now).toISOString();
const launch = (id = 'mission') => ({ id, name: 'Progress · Прогресс', net: '2026-12-01T00:00:00Z',
 net_precision: { name: 'Year' }, program: [{ id: 17 }], webcast_live: true,
 launch_service_provider: { name: 'Roscosmos', country: [{ name: 'Russia' }] },
 vid_urls: [{ url: 'https://www.youtube.com/watch?v=-UddWcF9BTM', publisher: 'Roscosmos TV', type: { id: 1 },
  language: { code: 'ru', name: 'Russian' }, live: false },
 { url: 'https://example.org/live', publisher: 'Independent', type: { id: 3 }, language: { code: 'en', name: 'English' } }] });
const body = results => ({ count: results.length, next: null, results });
function storage(initial = null) {
 const values = new Map(initial ? [[EVENTS_KEY, initial]] : []);
 return { values, get: async key => values.get(key), put: async (key, value) => values.set(key, JSON.parse(value)) };
}
const quiet = async fn => { const original = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = original; } };
const complete = async (initial = null) => {
 const kv = storage(initial); const calls = [];
 const snapshot = await refreshIssEvents({ STREAM_STATE: kv }, async url => {
  calls.push(new URL(url)); return Response.json(body(url.includes('/launches/') ? [launch()] : []));
 }, now);
 return { snapshot, calls, kv };
};

test('queries the ISS program and station, uses detailed launch videos, and caches shared coverage', async () => {
 const { snapshot, calls, kv } = await complete();
 assert.equal(calls.length, 2);
 assert.equal(calls[0].searchParams.get('program'), '17');
 assert.equal(calls[0].searchParams.get('mode'), 'detailed');
 assert.equal(calls[1].searchParams.get('spacestation__ids'), '4');
 assert.deepEqual([...kv.values.keys()], [EVENTS_KEY]);
 const result = publicSnapshot(snapshot, now);
 assert.equal(result.status, 'ok');
 const event = result.events[0];
 assert.deepEqual(event.countries, ['Russia']);
 assert.equal(event.videos[0].videoId, '-UddWcF9BTM');
 assert.equal(event.videos[0].coverage, 'official');
 assert.equal(event.videos[1].coverage, 'independent');
 assert.equal(broadcastState(event.videos[0], false, now), 'unconfirmed'); // aggregate live flag is not per-video evidence
 assert.equal(filterEvents([event], { language: 'ru', coverage: 'official', query: 'Прогресс', videosOnly: true }).length, 1);
 assert.equal(filterEvents([event], { language: 'ru', coverage: 'independent' }).length, 0);
});

test('normalization excludes non-ISS launches and unsafe links without losing valid alternatives', () => {
 assert.equal(normalizeEvent({ ...launch(), program: [{ id: 99 }] }, 'launches', checkedAt), null);
 const item = launch();
 item.vid_urls.push(...['javascript:alert(1)', 'https://user:pass@example.com/', 'http://youtube.com/', 'https://127.0.0.1/', 'https://test.local/'].map(url => ({ url })));
 item.vid_urls.push(item.vid_urls[0]);
 assert.equal(normalizeEvent(item, 'launches', checkedAt).videos.length, 2);
 assert.equal(safePublicUrl('https://a.localhost/'), null);
 assert.equal(safePublicUrl('https://[::ffff:127.0.0.1]/'), null);
 assert.equal(safePublicUrl('https://0.0.0.0/'), null);
 assert.equal(youtubeVideoId('https://youtube.com.attacker.org/watch?v=-UddWcF9BTM'), null);
 assert.equal(youtubeVideoId('https://youtu.be/-UddWcF9BTM'), '-UddWcF9BTM');
 assert.equal(youtubeVideoId('https://youtube.com/watch?v=bad'), null);
});

test('provisional dates and missing live evidence never become firm dates or ended claims', () => {
 const event = normalizeEvent(launch(), 'launches', checkedAt);
 assert.equal(formatEventTime(event, 'en-US'), '2026 · date to be confirmed');
 assert.equal(formatEventTime({ ...event, date: null, precision: 'Day' }, 'en-US'), 'Date to be confirmed');
 assert.match(formatEventTime({ ...event, precision: 'Month' }, 'en-US'), /December 2026.*confirmed/);
 assert.doesNotMatch(formatEventTime({ ...event, precision: 'Day' }, 'en-US'), /00:00/);
 assert.equal(broadcastState({ liveReported: false }, false, now), 'unconfirmed');
 assert.equal(broadcastState({ liveReported: true }, true, now), 'stale');
 assert.equal(broadcastState({ liveReported: true,archived:true }, false, now), 'unconfirmed');
 assert.equal(broadcastState({ liveReported: true,previouslyListed:true }, false, now), 'unconfirmed');
 assert.equal(broadcastState({ startAt: '2026-12-01T00:00:00Z' }, false, now), 'scheduled');
});

test('outage retains prior broadcasts, marks missing coverage, and removes fresh live labels', async () => quiet(async () => {
 const { snapshot } = await complete();
 const kv = storage(snapshot);
 const next = await refreshIssEvents({ STREAM_STATE: kv }, async () => { throw new Error('network'); }, now + 30 * 60000);
 const result = publicSnapshot(next, now + 30 * 60000);
 assert.equal(result.status, 'degraded');
 assert.equal(result.events.length, 1);
 assert.equal(result.events[0].stale, true);
 assert.equal(result.sources.launches.complete, false);
 assert.equal(publicSnapshot(snapshot, now + 76 * 60000).events[0].stale, true);
}));

test('bounded pagination reports incomplete coverage and never follows a foreign URL', async () => quiet(async () => {
 let calls = 0;
 const snapshot = await refreshIssEvents({ STREAM_STATE: storage() }, async url => {
  calls++;
  const u = new URL(url);
  if (u.pathname.includes('/events/')) return Response.json(body([]));
  const page = u.searchParams.get('offset') || '0';
  u.searchParams.set('offset', String(Number(page) + 20));
  return Response.json({ count: 100, results: [launch(page)], next: u.href });
 }, now);
 assert.equal(calls, 3);
 assert.equal(snapshot.sources.launches.pages, 2);
 assert.equal(publicSnapshot(snapshot, now).status, 'degraded');
 let unsafeCalls = 0;
 const unsafe = await refreshIssEvents({ STREAM_STATE: storage() }, async url => {
  unsafeCalls++;
  assert.equal(new URL(url).hostname, 'll.thespacedevs.com');
  return Response.json(url.includes('/launches/') ? { count: 2, results: [launch()], next: 'https://evil.example/' } : body([]));
 }, now);
 assert.equal(unsafeCalls, 2);
 assert.equal(unsafe.sources.launches.error, 'invalid_pagination');
}));

test('429 stops fanout and honors cooldown; routine repeated refreshes spend no upstream quota', async () => quiet(async () => {
 const kv = storage(); let calls = 0;
 const limited = await refreshIssEvents({ STREAM_STATE: kv }, async () => {
  calls++; return new Response('', { status: 429, headers: { 'retry-after': '3600' } });
 }, now);
 assert.equal(calls, 1);
 assert.equal(limited.retryAt, '2026-11-29T17:00:00.000Z');
 assert.equal(limited.sources.events.error, 'rate_limit_cooldown');
 await refreshIssEvents({ STREAM_STATE: kv }, () => { throw new Error('must not fetch'); }, now + 30 * 60000);
 const good = await complete();
 await refreshIssEvents({ STREAM_STATE: good.kv }, () => { throw new Error('must not fetch'); }, now + 5 * 60000);
 assert.equal(publicSnapshot(limited, now).status, 'unavailable');
}));

test('oversized or malformed responses cannot publish complete coverage', async () => quiet(async () => {
 for (const response of [() => new Response('{}', { headers: { 'content-length': '3000000' } }),
  () => Response.json({ results: [], count: 'unknown' }), () => new Response('bad JSON')]) {
  const snapshot = await refreshIssEvents({ STREAM_STATE: storage() }, async () => response(), now);
  assert.equal(publicSnapshot(snapshot, now).status, 'unavailable');
  assert.equal(snapshot.sources.launches.complete, false);
 }
}));

test('public reads only access KV and failures remain unknown rather than claiming zero events', async () => {
 const { kv } = await complete();
 const response = await onRequestGet({ env: { STREAM_STATE: kv } });
 assert.equal(response.headers.get('cache-control'), 'no-store');
 assert.equal((await response.json()).events.length, 1);
 assert.equal(publicSnapshot(null).status, 'pending');
 const failed = await onRequestGet({ env: { STREAM_STATE: { get: async () => { throw new Error('denied'); } } } });
 assert.equal((await failed.json()).status, 'unavailable');
});

test('partial newer pages replace duplicate older records while retaining missing previous events', async () => quiet(async () => {
 const old = (await complete()).snapshot; let calls = 0;
 const snapshot = await refreshIssEvents({ STREAM_STATE: storage(old) }, async url => {
  if (!url.includes('/launches/')) return Response.json(body([]));
  if (++calls > 1) throw new Error('page two unavailable');
  const next = new URL(url); next.searchParams.set('offset', '20');
  return Response.json({ count: 2, next: next.href, results: [{ ...launch(), name: 'Updated mission' }] });
 }, now + 30 * 60000);
 assert.equal(snapshot.sources.launches.events[0].title, 'Updated mission');
 assert.equal(publicSnapshot(snapshot, now + 30 * 60000).events[0].stale, true);
}));

test('only explicit terminal upstream launch statuses confirm completion', () => {
 for (const abbrev of ['Success','Failure','Partial Failure']) assert.equal(normalizeEvent({...launch(),status:{abbrev}},'launches',checkedAt).completed,true);
 for (const abbrev of ['Go','TBC','TBD','Hold','In Flight',null]) assert.equal(normalizeEvent({...launch(),status:{abbrev}},'launches',checkedAt).completed,false);
 assert.equal(normalizeEvent({...launch(),status:{abbrev:'Success'}},'events',checkedAt).completed,false);
});
