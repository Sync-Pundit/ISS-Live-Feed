import test from 'node:test';
import assert from 'node:assert/strict';
import { nasaPlusPlayer, refreshNasaPlus, nasaPlusEvents } from '../functions/_shared/nasa-plus.js';
import { EVENTS_KEY, refreshIssEvents, onRequestGet, publicSnapshot } from '../functions/api/events.js';
import { nasaPlusPageUrl, playableVideoId, broadcastState } from '../assets/js/event-model.js';

const now = Date.parse('2026-11-30T17:00:00Z');
const pageUrl = 'https://plus.nasa.gov/scheduled-video/ng-25-launch/';
const videoId = 'p60kliiJUTs';
const video = url => ({ url, videoId: null, publisher: 'NASA', liveReported: true });
const events = (urls = [pageUrl]) => [{ id: 'launch:1', title: 'Mission', videos: urls.map(video) }];
const player = (id = videoId) => `<video id="main-video" controls data-video-type="video/youtube"
 data-fallback-url="https://example.org/not-an-embed.m3u8" data-video-url="https://www.youtube.com/watch?v=${id}&amp;rel=0"></video>`;
const htmlResponse = (html = player()) => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const quiet = async fn => { const old = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = old; } };

test('resolves only exact official NASA+ programme paths and canonicalizes tracking links', () => {
 assert.equal(nasaPlusPageUrl(`${pageUrl}?utm_source=launch#watch`), pageUrl);
 assert.equal(nasaPlusPageUrl(pageUrl.slice(0, -1)), pageUrl);
 assert.equal(nasaPlusPageUrl('https://plus.nasa.gov/video/earth-views/'), 'https://plus.nasa.gov/video/earth-views/');
 for (const url of ['https://plus.nasa.gov/', 'https://plus.nasa.gov/wp-json/video/',
  'https://plus.nasa.gov.attacker.org/video/launch/', 'https://user:pass@plus.nasa.gov/video/launch/',
  'http://plus.nasa.gov/video/launch/', 'https://plus.nasa.gov:8080/video/launch/', 'https://127.0.0.1/video/launch/']) {
  assert.equal(nasaPlusPageUrl(url), null, url);
 }
});

test('reads the official main player without guessing from scripts, recommendations or HLS fallbacks', () => {
 assert.equal(nasaPlusPlayer(`<div class="a" class="b"></div>${player()}`), videoId);
 assert.equal(nasaPlusPlayer(player().replaceAll('"', "'")), videoId);
 assert.equal(nasaPlusPlayer(player().replace('video id', 'div id')), videoId);
 const unrelated = '<iframe src="https://www.youtube.com/embed/coverage001"></iframe>';
 for (const html of [unrelated, `<script>${player()}</script>`, `<!--${player()}-->`,
  player().replace('id="main-video"', 'id="recommended"'), player().replace('video/youtube', 'application/x-mpegURL'),
  player().replace('www.youtube.com', 'www.youtube.com.attacker.org'),
  player().replace('controls', 'data-video-url="https://youtu.be/coverage001"'), player() + player('coverage001')]) {
  assert.equal(nasaPlusPlayer(html), null, html);
 }
});

test('cached resolution supports playback while preserving NASA+ attribution and source-reported status', async () => {
 const calls = [];
 const cache = await refreshNasaPlus(events([pageUrl, `${pageUrl}?utm_source=ll2`]), {}, async (url, options) => {
  calls.push(url); assert.equal(options.redirect, 'manual'); assert.ok(options.signal);
  return htmlResponse();
 }, now);
 assert.deepEqual(calls, [pageUrl]);
 const resolved = nasaPlusEvents(events(), cache, now)[0].videos[0];
 assert.equal(resolved.url, pageUrl);
 assert.equal(resolved.publisher, 'NASA');
 assert.equal(playableVideoId(resolved), videoId);
 assert.equal(resolved.playerResolution.provider, 'NASA+');
 assert.equal(broadcastState(resolved, false, now), 'reported-live');
 assert.equal(broadcastState({ ...resolved, liveReported: false }, false, now), 'unconfirmed');
 assert.equal(broadcastState({ ...resolved, liveReported: false, endAt: new Date(now - 1000).toISOString() }, false, now), 'past');
 assert.equal(broadcastState({ ...resolved, liveReported: true, endAt: new Date(now - 1000).toISOString() }, false, now), 'past');
 await refreshNasaPlus(events(), cache, () => { throw new Error('must use cache'); }, now + 30 * 60000);
 const stale = nasaPlusEvents(events(), cache, now + 76 * 60000)[0].videos[0];
 assert.equal(playableVideoId(stale), videoId);
 assert.equal(broadcastState(stale, false, now + 76 * 60000), 'stale');
 assert.equal(nasaPlusEvents(events(), undefined, now)[0].videos[0].videoId, null);
});

test('a transport failure retains dated evidence, but a changed or removed main player replaces it', async () => quiet(async () => {
 const good = await refreshNasaPlus(events(), {}, async () => htmlResponse(), now);
 const later = now + 60 * 60000;
 const failed = await refreshNasaPlus(events(), good, async () => { throw new Error('timeout'); }, later);
 const retained = nasaPlusEvents(events(), failed, later)[0].videos[0];
 assert.equal(playableVideoId(retained), videoId);
 assert.equal(retained.playerResolution.checkedAt, new Date(now).toISOString());
 assert.equal(retained.playerResolution.status, 'stale');
 const changed = await refreshNasaPlus(events(), good, async () => htmlResponse(player('coverage002')), later);
 assert.equal(playableVideoId(nasaPlusEvents(events(), changed, later)[0].videos[0]), 'coverage002');
 const removed = await refreshNasaPlus(events(), good, async () => htmlResponse('<p>No player published</p>'), later);
 assert.equal(playableVideoId(nasaPlusEvents(events(), removed, later)[0].videos[0]), null);
 assert.equal(removed.pages[pageUrl].status, 'unsupported');
}));

test('resolver bounds requests and cache size, rotates deferred pages, and never fetches arbitrary hosts', async () => {
 const urls = Array.from({ length: 105 }, (_, i) => `https://plus.nasa.gov/video/mission-${i}/`);
 const catalog = events([...urls, 'https://evil.example/video/launch/', 'https://plus.nasa.gov/wp-admin/']);
 const calls = [];
 const fetcher = async url => { calls.push(url); return htmlResponse(); };
 const first = await refreshNasaPlus(catalog, {}, fetcher, now);
 assert.equal(first.requests, 4);
 assert.equal(first.truncated, true);
 assert.equal(Object.keys(first.pages).length, 100);
 const next = await refreshNasaPlus(catalog, first, fetcher, now + 30 * 60000);
 assert.equal(next.requests, 4);
 assert.equal(new Set(calls).size, 8);
 assert.ok(calls.every(url => nasaPlusPageUrl(url) === url));
});

test('NASA+ 429 halts only NASA fanout and respects host cooldown across all programme pages', async () => quiet(async () => {
 let calls = 0;
 const catalog = events([pageUrl, 'https://plus.nasa.gov/video/docking/']);
 const limited = await refreshNasaPlus(catalog, {}, async () => {
  calls++; return new Response('', { status: 429, headers: { 'retry-after': '7200' } });
 }, now);
 assert.equal(calls, 1);
 assert.equal(limited.retryAt, new Date(now + 7200000).toISOString());
 await refreshNasaPlus(catalog, limited, () => { throw new Error('cooldown must prevent requests'); }, now + 3600000);
 assert.equal(calls, 1);
}));

test('redirects, wrong content types and both declared and streamed oversized pages cannot resolve a player', async () => quiet(async () => {
 for (const response of [() => new Response('', { status: 302, headers: { location: 'https://evil.example/' } }),
  () => new Response(player(), { headers: { 'content-type': 'application/json' } }),
  () => new Response(player(), { headers: { 'content-type': 'text/html', 'content-length': '2000000' } }),
  () => htmlResponse(player() + ' '.repeat(1024 * 1024))]) {
  const cache = await refreshNasaPlus(events(), null, async () => response(), now);
  assert.equal(playableVideoId(nasaPlusEvents(events(), cache, now)[0].videos[0]), null);
  assert.equal(cache.pages[pageUrl].status, 'unavailable');
 }
}));

test('NASA+ playback requires matching page and player evidence, not an arbitrary injected videoId', async () => {
 const cache = await refreshNasaPlus(events(), {}, async () => htmlResponse(), now);
 const resolved = nasaPlusEvents(events(), cache, now)[0].videos[0];
 for (const changed of [{ videoId: 'coverage001' }, { url: 'https://evil.example/video/launch/' },
  { playerResolution: { ...resolved.playerResolution, provider: 'X' } },
  { playerResolution: { ...resolved.playerResolution, pageUrl: 'https://plus.nasa.gov/video/different/' } },
  { playerResolution: { ...resolved.playerResolution, status: 'unsupported' } },
  { playerResolution: { ...resolved.playerResolution, checkedAt: null } }]) {
  assert.equal(playableVideoId({ ...resolved, ...changed }), null);
 }
});

test('scheduled catalog enrichment is shared and public reads perform no NASA discovery', async () => {
 const values = new Map(); const calls = [];
 const env = { STREAM_STATE: { get: async key => values.get(key), put: async (key, value) => values.set(key, JSON.parse(value)) } };
 const item = { id: 'ng-25', name: 'Launch', program: [{ id: 17 }], vid_urls: [{ url: pageUrl, publisher: 'NASA', live: false }] };
 await refreshIssEvents(env, async url => {
  calls.push(url);
  if (new URL(url).hostname === 'plus.nasa.gov') return htmlResponse();
  const results = url.includes('/launches/') ? [item] : [];
  return Response.json({ count: results.length, next: null, results });
 }, now);
 assert.equal(calls.length, 3);
 const cache = values.get(EVENTS_KEY);
 assert.equal(cache.requests, 2); // LL2 quota is independent of the bounded NASA budget.
 assert.equal(cache.nasaPlus.requests, 1);
 const result = publicSnapshot(cache, now);
 assert.equal(playableVideoId(result.events[0].videos[0]), videoId);
 const original = globalThis.fetch;
 globalThis.fetch = () => { throw new Error('public reads must use KV'); };
 try {
  const publicResponse = await onRequestGet({ env });
  assert.equal(playableVideoId((await publicResponse.json()).events[0].videos[0]), videoId);
 } finally { globalThis.fetch = original; }
 assert.equal(calls.length, 3);
});
