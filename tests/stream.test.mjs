import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverLiveStream, onRequestGet, refreshLiveStream } from '../functions/api/stream.js';

const channelId = 'official-nasa-channel';
const station = (id, title, overrides = {}) => ({
	id,
	snippet: { channelId, title, liveBroadcastContent: 'live', ...overrides.snippet },
	status: { embeddable: true, ...overrides.status }
});

function api(responses, calls) {
	return async url => {
		const path = url.pathname.split('/').at(-1);
		calls.push({ path, params: Object.fromEntries(url.searchParams) });
		return Response.json(responses[path]);
	};
}

function storage(initial = null) {
	let value = initial;
	return {
		get: async () => value,
		put: async (_key, next) => { value = JSON.parse(next); }
	};
}

test('discovers the current embeddable NASA station camera without a fixed video ID', async () => {
	const calls = [];
	const result = await discoverLiveStream('test-key', api({
		channels: { items: [{ id: channelId }] },
		search: { items: ['news', 'camera', 'hd', 'spoof'].map(videoId => ({ id: { videoId } })) },
		videos: { items: [
			station('news', 'NASA Live: Space Station docking coverage'),
			station('camera', 'Live Video from the International Space Station'),
			station('hd', 'Live High-Definition Views from the International Space Station'),
			station('spoof', 'ISS live camera', { snippet: { channelId: 'another-channel' } })
		] }
	}, calls));
	assert.equal(result.status, 'live');
	assert.equal(result.videoId, 'hd');
	assert.deepEqual(calls.map(call => call.path), ['channels', 'search', 'videos']);
	assert.equal(calls[0].params.forHandle, '@NASA');
	assert.equal(calls[1].params.channelId, channelId);
	assert.equal(calls[1].params.eventType, 'live');
});

test('does not label an upcoming, unembeddable, or event video as a live camera', async () => {
	const result = await discoverLiveStream('test-key', api({
		channels: { items: [{ id: channelId }] },
		search: { items: ['upcoming', 'blocked', 'launch'].map(videoId => ({ id: { videoId } })) },
		videos: { items: [
			station('upcoming', 'ISS live camera', { snippet: { liveBroadcastContent: 'upcoming' } }),
			station('blocked', 'ISS live camera', { status: { embeddable: false } }),
			station('launch', 'NASA Live: Space Station launch coverage')
		] }
	}, []));
	assert.equal(result.status, 'unavailable');
	assert.equal(result.videoId, null);
});

test('stores one scheduled result and serves it without another YouTube call', async () => {
	const calls = [];
	const env = { YOUTUBE_API_KEY: 'test-key', STREAM_STATE: storage() };
	await refreshLiveStream(env, api({
		channels: { items: [{ id: channelId }] },
		search: { items: [{ id: { videoId: 'current' } }] },
		videos: { items: [station('current', 'Live Video from the International Space Station')] }
	}, calls));
	const response = await onRequestGet({ env });
	assert.equal((await response.json()).videoId, 'current');
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.equal(calls.length, 3);
});

test('retains an expired station video as unconfirmed so playback can still be tried', async () => {
	const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
	const env = { STREAM_STATE: storage({ videoId: 'oldcamera01', status: 'live', checkedAt: old }) };
	const response = await onRequestGet({ env });
	const result = await response.json();
	assert.equal(result.status, 'unconfirmed');
	assert.equal(result.videoId, 'oldcamera01');
	assert.equal(result.verifiedAt, old);
	assert.equal(result.degraded, true);
});

test('failed scheduled discovery retains the last camera without refreshing its verified timestamp', async () => {
	const verifiedAt = new Date(Date.now() - 3600000).toISOString();
	const env = { STREAM_STATE: storage({ videoId: 'oldcamera01', status: 'live', checkedAt: verifiedAt }) };
	const first = await refreshLiveStream(env);
	assert.equal(first.videoId, 'oldcamera01');
	assert.equal(first.status, 'unconfirmed');
	assert.equal(first.verifiedAt, verifiedAt);
	const second = await refreshLiveStream(env);
	assert.equal(second.verifiedAt, verifiedAt);
	assert.equal((await (await onRequestGet({ env })).json()).videoId, 'oldcamera01');
});

test('missing or rejected keys never publish a video or reveal the key', async () => {
	const env = { STREAM_STATE: storage() };
	const withoutKey = await refreshLiveStream(env, () => { throw new Error('fetch should not run'); });
	assert.equal(withoutKey.status, 'unavailable');
	const logged = [];
	const originalError = console.error;
	console.error = (...args) => logged.push(args.join(' '));
	try {
		env.YOUTUBE_API_KEY = 'private-test-key';
		const rejected = await refreshLiveStream(env, async () => Response.json({
			error: { errors: [{ reason: 'accessNotConfigured' }] }
		}, { status: 403 }));
		assert.equal(rejected.status, 'unavailable');
		assert.equal(rejected.videoId, null);
		assert.match(logged[0], /accessNotConfigured/);
		assert.doesNotMatch(logged.join(' '), /private-test-key/);
		await refreshLiveStream(env, async url => { throw new Error(`failed to fetch ${url}`); });
		assert.match(logged[1], /network/);
		assert.doesNotMatch(logged.join(' '), /private-test-key/);
	} finally {
		console.error = originalError;
	}
});

test('manual mission selection survives discovery refresh and never claims verified live playback', async () => {
	const now = Date.now();
	const event = {
		videoId: 'YLrybIli73I', title: 'Cygnus XL CRS-25 launch',
		officialUrl: 'https://plus.nasa.gov/scheduled-video/launch/',
		startsAt: new Date(now + 60000).toISOString(),
		expiresAt: new Date(now + 3600000).toISOString(), checkedAt: new Date(now).toISOString()
	};
	const values = new Map([['nasa-manual-event', event]]);
	const env = { STREAM_STATE: {
		get: async key => values.get(key),
		put: async (key, value) => values.set(key, JSON.parse(value))
	} };
	await refreshLiveStream(env);
	let result = await (await onRequestGet({ env })).json();
	assert.equal(result.videoId, event.videoId);
	assert.equal(result.status, 'scheduled');
	assert.equal(result.manual, true);
	event.startsAt = new Date(now - 60000).toISOString();
	result = await (await onRequestGet({ env })).json();
	assert.equal(result.status, 'event');
	assert.notEqual(result.status, 'live');
	event.expiresAt = new Date(now - 1000).toISOString();
	result = await (await onRequestGet({ env })).json();
	assert.equal(result.status, 'unavailable');
	assert.equal(result.videoId, null);
});

test('manual events reject a foreign official source and malformed video identity', async () => {
	for (const invalid of [{ officialUrl: 'https://example.com/' }, { videoId: 'bad.video!' }]) {
		const event = { videoId: 'YLrybIli73I', officialUrl: 'https://plus.nasa.gov/',
			startsAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), ...invalid };
		const env = { STREAM_STATE: { get: async key => key === 'nasa-manual-event' ? event : null } };
		assert.equal((await (await onRequestGet({ env })).json()).videoId, null);
	}
});

test('Google key restriction diagnostics are retained without logging provider messages or secrets', async () => {
	const logs = [];
	const original = console.error;
	console.error = (...args) => logs.push(args.join(' '));
	try {
		await refreshLiveStream({ YOUTUBE_API_KEY: 'private-test-key', STREAM_STATE: storage() }, async () => Response.json({
			error: { message: 'private-test-key must not be logged', details: [{ reason: 'API_KEY_HTTP_REFERRER_BLOCKED' }] }
		}, { status: 403 }));
		assert.match(logs[0], /API_KEY_HTTP_REFERRER_BLOCKED/);
		assert.doesNotMatch(logs.join(' '), /private-test-key/);
	} finally { console.error = original; }
});

test('station view bypasses manual coverage without deleting it or making provider calls', async () => {
	const manual = { videoId: 'YLrybIli73I', officialUrl: 'https://plus.nasa.gov/',
		startsAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() };
	const keys = [];
	const env = { STREAM_STATE: { get: async key => { keys.push(key); return key === 'nasa-manual-event' ? manual : null; } } };
	const result = await (await onRequestGet({ env, request: new Request('https://iss.example/api/stream?view=station') })).json();
	assert.equal(result.videoId, null);
	assert.deepEqual(keys, ['nasa-iss-live']);
	assert.equal((await (await onRequestGet({ env })).json()).manual, true);
});
