import { json } from '../_shared/utils.js';
import { safePublicUrl, youtubeVideoId } from '../../assets/js/event-model.js';
import { refreshNasaPlus, nasaPlusEvents } from '../_shared/nasa-plus.js';

export const EVENTS_KEY = 'iss-event-catalog-v1';
const API = 'https://ll.thespacedevs.com/2.3.0/';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 2;
const STALE_MS = 75 * 60 * 1000;
const SOURCES = {
	launches: 'launches/upcoming/?program=17&mode=detailed&limit=20',
	events: 'events/upcoming/?spacestation__ids=4&mode=normal&limit=30'
};
const text = (value, max = 250) => typeof value === 'string' ? value.slice(0, max) : '';
const list = value => Array.isArray(value) ? value : [];
const timestamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

function normalizeVideos(items) {
	const seen = new Set();
	return list(items).slice(0, 30).flatMap(item => {
		const url = safePublicUrl(item.url);
		if (!url || seen.has(url)) return [];
		seen.add(url);
		return [{ url, videoId: youtubeVideoId(url), title: text(item.title), publisher: text(item.publisher || item.source),
			domain: new URL(url).hostname, coverage: item.type?.id === 1 ? 'official' : item.type?.id === 3 ? 'independent' : 'unclassified',
			language: text(item.language?.code, 20) || 'und', languageName: text(item.language?.name, 80) || 'Unspecified',
			startAt: timestamp(item.start_time), endAt: timestamp(item.end_time),
			liveReported: typeof item.live === 'boolean' ? item.live : null }];
	});
}

export function normalizeEvent(item, source, checkedAt) {
	if (!item || item.id === undefined || !text(item.name)) return null;
	if (source === 'launches' && !list(item.program).some(program => program.id === 17)) return null;
	const provider = item.launch_service_provider;
	const countries = list(provider?.country).slice(0, 10).map(country => text(country.name, 100)).filter(Boolean);
	return { id: `${source === 'launches' ? 'launch' : 'event'}:${text(String(item.id), 80)}`,
		title: text(item.name), category: source === 'launches' ? 'Launch' : text(item.type?.name, 80) || 'Mission event',
		date: timestamp(item.net || item.date), precision: text((item.net_precision || item.date_precision)?.name, 50) || 'Unknown',
		operator: text(provider?.name || list(item.agencies).map(agency => agency.name).join(', ')), countries,
		description: text(item.description || item.mission?.description, 700),
		lastUpdated: timestamp(item.last_updated), checkedAt,
		sourceUrl: `${API}${source}/${encodeURIComponent(item.id)}/`,
		videos: normalizeVideos(item.vid_urls) };
}

async function boundedJson(response) {
	if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('response_too_large');
	if (!response.body) throw new Error('empty_response');
	const reader = response.body.getReader();
	const chunks = [];
	let size = 0;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BYTES) { await reader.cancel(); throw new Error('response_too_large'); }
			chunks.push(value);
		}
	} finally { reader.releaseLock(); }
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder().decode(bytes));
}

function retryTime(value, now) {
	const seconds = Number(value);
	const date = Number.isFinite(seconds) && value !== null ? now + Math.max(seconds, 60) * 1000 : Date.parse(value);
	return new Date(Number.isFinite(date) ? date : now + 3600000).toISOString();
}

function nextPage(value, source) {
	if (!value) return null;
	try {
		const url = new URL(value);
		const first = new URL(SOURCES[source], API);
		if (url.origin !== first.origin || url.pathname !== first.pathname || url.username || url.password) throw new Error();
		for (const [key, value] of first.searchParams) if (url.searchParams.get(key) !== value) throw new Error();
		return url.href;
	} catch { throw new Error('invalid_pagination'); }
}

export async function refreshIssEvents(env, fetcher = fetch, now = Date.now()) {
	let previous;
	try { previous = await env.STREAM_STATE.get(EVENTS_KEY, 'json'); } catch { /* start with explicit unknown coverage */ }
	if (Date.parse(previous?.retryAt) > now || now - Date.parse(previous?.attemptedAt) < 25 * 60000) return previous;
	const checkedAt = new Date(now).toISOString();
	const sources = {};
	let retryAt = null;
	let requests = 0;
	for (const source of Object.keys(SOURCES)) {
		const old = previous?.sources?.[source];
		const events = [];
		let url = new URL(SOURCES[source], API).href;
		let total = null;
		let pages = 0;
		try {
			if (retryAt) throw new Error('rate_limit_cooldown');
			while (url && pages < MAX_PAGES) {
				requests += 1;
				const response = await fetcher(url, { signal: AbortSignal.timeout(10000), redirect: 'manual', headers: { Accept: 'application/json' } });
				if (response.status === 429) {
					retryAt = retryTime(response.headers.get('retry-after'), now);
					throw new Error('rate_limited');
				}
				if (!response.ok) throw new Error(`upstream_http_${response.status}`);
				const body = await boundedJson(response);
				if (!Array.isArray(body.results) || !Number.isInteger(body.count) || body.count < 0) throw new Error('invalid_response');
				total = body.count;
				for (const item of body.results.slice(0, 100)) {
					const event = normalizeEvent(item, source, checkedAt);
					if (event) events.push(event);
				}
				url = nextPage(body.next, source);
				pages += 1;
			}
			const unique = [...new Map(events.map(event => [event.id, event])).values()];
			sources[source] = { status: 'ok', checkedAt, attemptedAt: checkedAt, complete: !url && unique.length === total,
				total, returned: unique.length, pages, events: unique };
		} catch (error) {
			const reason = ['response_too_large', 'empty_response', 'invalid_response', 'invalid_pagination', 'rate_limited', 'rate_limit_cooldown'].includes(error.message)
				|| /^upstream_http_\d+$/.test(error.message) ? error.message : 'upstream_unavailable';
			sources[source] = { ...(old || {}), status: old?.checkedAt ? 'stale' : 'unavailable', attemptedAt: checkedAt,
				complete: false, error: reason, events: [...new Map([...list(old?.events), ...events].map(event => [event.id, event])).values()] };
			console.warn(JSON.stringify({ event: 'iss_events_source_failed', source, reason }));
		}
	}
	const nasaPlus = await refreshNasaPlus(Object.values(sources).flatMap(source => list(source.events)), previous?.nasaPlus, fetcher, now);
	const snapshot = { schema_version: 'iss.events.v1', attemptedAt: checkedAt, retryAt, requests, sources, nasaPlus };
	await env.STREAM_STATE.put(EVENTS_KEY, JSON.stringify(snapshot));
	return snapshot;
}

export function publicSnapshot(snapshot, now = Date.now()) {
	if (snapshot?.schema_version !== 'iss.events.v1') return { status: 'pending', checkedAt: null, events: [], sources: {},
		note: 'Waiting for the first mission schedule check.', attribution: 'The Space Devs · Launch Library 2' };
	const sources = {};
	const events = [];
	for (const name of Object.keys(SOURCES)) {
		const source = snapshot.sources?.[name] || {};
		const stale = source.status !== 'ok' || !Number.isFinite(Date.parse(source.checkedAt)) || now - Date.parse(source.checkedAt) > STALE_MS;
		sources[name] = { status: stale ? source.checkedAt ? 'stale' : 'unavailable' : 'ok',
			checkedAt: source.checkedAt || null, complete: !stale && source.complete === true,
			total: source.total ?? null, returned: source.returned ?? 0 };
		for (const item of list(source.events)) events.push({ ...item, stale });
	}
	events.sort((a, b) => (Date.parse(a.date) || Infinity) - (Date.parse(b.date) || Infinity));
	const healthy = events.length <= 100 && Object.values(sources).every(source => source.status === 'ok' && source.complete);
	return { status: healthy ? 'ok' : events.length ? 'degraded' : 'unavailable', checkedAt: snapshot.attemptedAt,
		events: nasaPlusEvents(events.slice(0, 100), snapshot.nasaPlus, now), sources, retryAt: snapshot.retryAt, truncated: events.length > 100,
		note: healthy ? 'Schedules can change. Live labels are reported by the broadcaster; playback is not independently verified.'
			: 'Some schedule coverage is stale or incomplete. Listed broadcasts may have changed.',
		attribution: 'The Space Devs · Launch Library 2', sourceUrl: 'https://thespacedevs.com/llapi' };
}

export async function onRequestGet({ env }) {
	try { return json(publicSnapshot(await env.STREAM_STATE.get(EVENTS_KEY, 'json')), { cacheControl: 'no-store' }); }
	catch { return json({ status: 'unavailable', checkedAt: null, events: [], sources: {}, note: 'Mission schedule temporarily unavailable.' }, { cacheControl: 'no-store' }); }
}
