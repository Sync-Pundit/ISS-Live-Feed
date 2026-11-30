import test from 'node:test';
import assert from 'node:assert/strict';

let serial = 0;
const tick = () => new Promise(resolve => setImmediate(resolve));
const unavailable = { status: 'unavailable', title: 'Station unavailable', videoId: null };
const video = (id, extra = {}) => ({ videoId: id, url: `https://youtu.be/${id}`, publisher: id,
	languageName: 'English', coverage: 'official', ...extra });
const mission = (videos, extra = {}) => ({ id: 'launch:1', title: 'Mission coverage', checkedAt: new Date().toISOString(), videos, ...extra });

async function harness(t, initial = unavailable, apiReady = true, waitForInitial = true) {
	const saved = Object.fromEntries(['window', 'document', 'fetch', 'setInterval', 'setTimeout', 'clearTimeout'].map(key => [key, globalThis[key]]));
	class Element extends EventTarget {
		children = []; innerHTML = ''; textContent = '';
		classList = { toggle() {} };
		replaceChildren(...children) { this.children = children; this.innerHTML = ''; }
		appendChild(child) { this.children.push(child); }
		querySelector() { return new Element(); }
	}
	const nodes = new Map(['stream-status', 'video-overlay', 'stream-title', 'stream-source', 'stream-checked', 'stream-note', 'stream-official', 'yt-player', 'refresh-stream', 'show-featured', 'show-station'].map(id => [id, new Element()]));
	const players = [], loaded = [], requests = [], intervals = [], timeouts = new Map();
	let response = initial;
	const window = new EventTarget(); window.location = { origin: 'https://iss.example' };
	const yt = { PlayerState: { ENDED: 0, PLAYING: 1 }, Player: class {
		constructor(target, options) { this.options = options; players.push(this); loaded.push(options.videoId); }
		destroy() { this.destroyed = true; }
	} };
	if (apiReady) window.YT = yt;
	Object.assign(globalThis, { window, document: { getElementById: id => nodes.get(id), createElement: () => new Element(), visibilityState: 'visible' },
		fetch: async (url, options) => {
			requests.push(url);
			return Response.json(typeof response === 'function' ? await response(url, options) : response);
		},
		setInterval: callback => { intervals.push(callback); return intervals.length; },
		setTimeout: callback => { const id = Symbol(); timeouts.set(id, callback); return id; }, clearTimeout: id => timeouts.delete(id) });
	t.after(() => Object.assign(globalThis, saved));
	const module = await import(`../assets/js/stream.js?failover=${serial++}`);
	const start = module.initStream();
	if (waitForInitial) await start;
	return { ...module, start, nodes, players, loaded, requests, intervals, timeouts,
		catalog(events) { const event = new Event('iss-events-updated'); event.detail = events; window.dispatchEvent(event); },
		ready() { window.YT = yt; window.onYouTubeIframeAPIReady(); },
		respond(value) { response = value; },
		error() { players.at(-1).options.events.onError(); },
		ended() { players.at(-1).options.events.onStateChange({ data: 0 }); }
	};
}

test('failed station discovery automatically uses a stale listed broadcast without calling providers', async t => {
	const h = await harness(t);
	h.catalog([mission([video('coverage001')], { stale: true })]);
	assert.deepEqual(h.loaded, ['coverage001']);
	assert.match(h.nodes.get('stream-status').innerHTML, /status out of date/);
	assert.match(h.nodes.get('stream-note').textContent, /alternative broadcast/);
	assert.equal(h.nodes.get('stream-official').href, 'https://youtu.be/coverage001');
	assert.deepEqual(h.requests, ['/api/stream']);
	assert.equal(h.nodes.get('yt-player').innerHTML, '');
});

test('tries distinct alternatives before the empty state, suppressing failures across metadata refreshes', async t => {
	const h = await harness(t, { status: 'live', videoId: 'station0001' });
	const event = mission([video('coverage001'), video('coverage001'), video('coverage002')]);
	h.catalog([event]);
	assert.deepEqual(h.loaded, ['station0001']);
	h.error();
	assert.deepEqual(h.loaded, ['station0001', 'coverage001']);
	h.catalog([event]); // does not resurrect the failed station or restart healthy coverage
	await h.intervals[0]();
	await tick();
	assert.deepEqual(h.loaded, ['station0001', 'coverage001']);
	h.error();
	assert.deepEqual(h.loaded, ['station0001', 'coverage001', 'coverage002']);
	h.error();
	assert.match(h.nodes.get('yt-player').innerHTML, /between signals/);
	assert.equal(h.timeouts.size, 1);
	h.catalog([event]);
	assert.equal(h.loaded.length, 3);
});

test('selected mission failures prefer another broadcaster for that mission and recover when new candidates arrive', async t => {
	const h = await harness(t);
	const event = mission([video('coverage001'), video('coverage002')]);
	h.selectBroadcast(event, event.videos[0]);
	h.error();
	assert.deepEqual(h.loaded, ['coverage001', 'coverage002']);
	h.error();
	assert.match(h.nodes.get('yt-player').innerHTML, /between signals/);
	h.catalog([event, mission([video('coverage003')], { id: 'event:2' })]);
	assert.equal(h.loaded.at(-1), 'coverage003');
});

test('ended coverage switches to another eligible source and stale player callbacks are ignored', async t => {
	const h = await harness(t, { status: 'live', videoId: 'station0001' });
	h.catalog([mission([video('coverage001')])]);
	const oldPlayer = h.players[0];
	h.ended();
	assert.equal(h.loaded.at(-1), 'coverage001');
	oldPlayer.options.events.onError();
	assert.equal(h.loaded.length, 2);
	assert.equal(h.nodes.get('yt-player').innerHTML, '');
});

test('a failed metadata check preserves the current video with an unconfirmed label', async t => {
	const h = await harness(t, { status: 'live', videoId: 'station0001' });
	h.respond(unavailable);
	await h.intervals[0]();
	await tick();
	assert.deepEqual(h.loaded, ['station0001']);
	assert.equal(h.players[0].destroyed, undefined);
	assert.match(h.nodes.get('stream-status').innerHTML, /live status unconfirmed/);
});

test('catalogs arriving before the YouTube API still load when the API becomes ready', async t => {
	const h = await harness(t, unavailable, false);
	h.catalog([mission([video('coverage001')])]);
	assert.equal(h.loaded.length, 0);
	h.ready();
	assert.deepEqual(h.loaded, ['coverage001']);
});

test('rejects external, malformed and mismatched video links and ranks reported live before scheduled', async t => {
	const h = await harness(t);
	h.catalog([mission([
		video('coverage001', { url: 'https://example.com/watch?v=coverage001' }),
		video('coverage002', { url: 'javascript:alert(1)' }),
		video('coverage003', { url: 'https://youtu.be/coverage004' }),
		video('coverage005', { startAt: new Date(Date.now() + 3600000).toISOString() }),
		video('coverage006', { liveReported: true })
	])]);
	assert.deepEqual(h.loaded, ['coverage006']);
	assert.match(h.nodes.get('stream-status').innerHTML, /live reported/);
});

test('resolved NASA+ programmes can be selected and fail over without duplicating their YouTube mirror', async t => {
	const h = await harness(t);
	const nasaUrl = 'https://plus.nasa.gov/scheduled-video/launch/';
	const nasa = video('coverage001', { url: nasaUrl, publisher: 'NASA+', liveReported: false,
		endAt: new Date(Date.now() - 1000).toISOString(), playerResolution: { provider: 'NASA+', pageUrl: nasaUrl,
			playerUrl: 'https://www.youtube.com/watch?v=coverage001', status: 'resolved', checkedAt: new Date().toISOString() } });
	const event = mission([nasa, video('coverage001'), video('coverage002')]);
	h.selectBroadcast(event, nasa);
	assert.deepEqual(h.loaded, ['coverage001']);
	assert.equal(h.nodes.get('stream-official').href, nasaUrl);
	assert.match(h.nodes.get('stream-status').innerHTML, /past coverage window/);
	h.error();
	assert.deepEqual(h.loaded, ['coverage001', 'coverage002']);
});

test('automatic fallback includes resolved NASA+ pages and rejects unverified NASA+ video IDs', async t => {
	const h = await harness(t);
	const nasaUrl = 'https://plus.nasa.gov/video/earth-views/';
	h.catalog([mission([video('coverage001', { url: nasaUrl }), video('coverage002', { url: nasaUrl,
		playerResolution: { provider: 'NASA+', pageUrl: nasaUrl, playerUrl: 'https://youtu.be/coverage002',
			status: 'stale', checkedAt: new Date().toISOString() } })])]);
	assert.deepEqual(h.loaded, ['coverage002']);
	assert.equal(h.nodes.get('stream-official').href, nasaUrl);
	assert.match(h.nodes.get('stream-status').innerHTML, /status out of date/);
});

test('catalog X links never enter automatic playback or interrupt a working YouTube player', async t => {
	const h = await harness(t, { status: 'live', videoId: 'station0001' });
	h.catalog([mission([{ url: 'https://x.com/i/broadcasts/2gqOaJVRyzQolq', publisher: 'X', liveReported: true }])]);
	assert.deepEqual(h.loaded, ['station0001']);
	assert.equal(h.players[0].destroyed, undefined);
	assert.deepEqual(h.requests, ['/api/stream']);
});

for (const button of ['show-featured', 'show-station']) {
	for (const failure of ['error', 'ended']) {
		test(`${failure} during a pending ${button} lookup does not discard the user's response`, async t => {
			const h = await harness(t, { status: 'live', videoId: 'station0001' });
			h.catalog([mission([video('coverage001')])]);
			let finish;
			h.respond(() => new Promise(resolve => { finish = resolve; }));
			h.nodes.get(button).dispatchEvent(new Event('click'));
			assert.equal(typeof finish, 'function');
			h[failure]();
			assert.equal(h.loaded.at(-1), 'coverage001');
			finish({ status: 'live', videoId: 'station0002', title: 'Requested replacement' });
			await tick();
			assert.equal(h.loaded.at(-1), 'station0002');
			assert.equal(h.nodes.get('stream-title').textContent, 'Requested replacement');
		});
	}
	test(`${button} preserves healthy playback when its metadata lookup has no usable source`, async t => {
		const h = await harness(t, { status: 'live', videoId: 'station0001', title: 'Playing station' });
		h.respond(unavailable);
		h.nodes.get(button).dispatchEvent(new Event('click'));
		await tick();
		assert.deepEqual(h.loaded, ['station0001']);
		assert.equal(h.players[0].destroyed, undefined);
		assert.equal(h.nodes.get('stream-title').textContent, 'Playing station');
		assert.match(h.nodes.get('stream-status').innerHTML, /live status unconfirmed/);
		assert.equal(h.nodes.get('yt-player').innerHTML, '');
	});
}

for (const hasReplacement of [true, false]) {
	test(`an expired manual event ${hasReplacement ? 'yields to a usable station camera' : 'keeps playing when station metadata is unavailable'}`, async t => {
		const expiresAt = new Date(Date.now() + 60000).toISOString();
		const h = await harness(t, { status: 'event', videoId: 'mission0001', title: 'Manual mission', manual: true, expiresAt });
		const now = Date.now;
		Date.now = () => now() + 120000;
		t.after(() => { Date.now = now; });
		h.respond(hasReplacement ? { status: 'live', videoId: 'station0001', title: 'Station camera' } : unavailable);
		await h.intervals[0]();
		await tick();
		assert.deepEqual(h.loaded, hasReplacement ? ['mission0001', 'station0001'] : ['mission0001']);
		assert.equal(h.nodes.get('stream-title').textContent, hasReplacement ? 'Station camera' : 'Manual mission');
		assert.equal(Boolean(h.players[0].destroyed), hasReplacement);
		if (!hasReplacement) assert.match(h.nodes.get('stream-status').innerHTML, /live status unconfirmed/);
	});
}

const manual = (videoId, title = 'Manual mission') => ({ status: 'event', videoId, title, manual: true,
	expiresAt: new Date(Date.now() + 3600000).toISOString() });

for (const preferred of [
	{ status: 'live', videoId: 'station0001', title: 'Station camera' },
	manual('mission0001'),
	unavailable
]) {
	test(`startup catalog waits for the initial ${preferred.status} stream response`, async t => {
		let finish;
		const h = await harness(t, () => new Promise(resolve => { finish = resolve; }), true, false);
		h.catalog([mission([video('coverage001', { startAt: new Date(Date.now() + 3600000).toISOString() })])]);
		assert.deepEqual(h.loaded, []);
		finish(preferred);
		await h.start;
		assert.deepEqual(h.loaded, [preferred.videoId || 'coverage001']);
	});
}

test('an explicit broadcast can play before startup metadata and survives its late response', async t => {
	let finish;
	const h = await harness(t, () => new Promise(resolve => { finish = resolve; }), true, false);
	const event = mission([video('coverage001')]);
	h.catalog([event]);
	h.selectBroadcast(event, event.videos[0]);
	assert.deepEqual(h.loaded, ['coverage001']);
	finish(manual('mission0001'));
	await h.start;
	assert.deepEqual(h.loaded, ['coverage001']);
});

test('aborted startup metadata releases the catalog fallback', async t => {
	let abort;
	const h = await harness(t, (_url, options) => new Promise((_resolve, reject) => {
		assert.ok(options.signal instanceof AbortSignal);
		abort = () => reject(new DOMException('Timed out', 'TimeoutError'));
	}), true, false);
	h.catalog([mission([video('coverage001')])]);
	assert.deepEqual(h.loaded, []);
	abort();
	await h.start;
	assert.deepEqual(h.loaded, ['coverage001']);
});

for (const source of ['station', 'catalog', 'manual']) {
	test(`a newly published manual event replaces automatic ${source} playback`, async t => {
		const first = source === 'station' ? { status: 'live', videoId: 'station0001' }
			: source === 'manual' ? manual('mission0001') : unavailable;
		const h = await harness(t, first);
		if (source === 'catalog') h.catalog([mission([video('coverage001')])]);
		h.respond(manual('mission0002', 'New manual mission'));
		await h.intervals[0]();
		await tick();
		assert.equal(h.loaded.length, 2);
		assert.equal(h.loaded.at(-1), 'mission0002');
		assert.equal(h.nodes.get('stream-title').textContent, 'New manual mission');
	});
}

test('a manual event published on refresh does not override an explicit broadcast selection', async t => {
	const h = await harness(t, { status: 'live', videoId: 'station0001' });
	const event = mission([video('coverage001')]);
	h.selectBroadcast(event, event.videos[0]);
	h.respond(manual('mission0002'));
	await h.intervals[0]();
	await tick();
	assert.deepEqual(h.loaded, ['station0001', 'coverage001']);
	assert.equal(h.nodes.get('stream-title').textContent, event.title);
});
