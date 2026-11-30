import { json } from '../_shared/utils.js';

const NASA_HANDLE = '@NASA';
const STREAM_KEY = 'nasa-iss-live';
const MANUAL_EVENT_KEY = 'nasa-manual-event';
const MAX_AGE_MS = 45 * 60 * 1000;
const STATION_TITLE = /\b(?:international space station|space station|iss)\b/i;
const CAMERA_TITLE = /\b(?:live|views?|camera|feed)\b/i;
const EVENT_TITLE = /\b(?:launch|docking|undocking|departure|arrival|briefing|conference|re-entry|splashdown)\b/i;

function unavailable(note, checkedAt = new Date().toISOString()) {
	return {
		videoId: null,
		embedUrl: null,
		title: 'Station video unavailable',
		source: 'NASA YouTube',
		status: 'unavailable',
		officialUrl: 'https://www.nasa.gov/live/',
		checkedAt,
		note
	};
}

function lastKnownStream(state, checkedAt, note) {
	if (!/^[\w-]{11}$/.test(state?.videoId || '')) return null;
	return { ...state, status: 'unconfirmed', degraded: true, checkedAt,
		verifiedAt: state.verifiedAt || state.checkedAt,
		note: `${note} Trying the last known station video; current live status is unconfirmed.` };
}

async function youtube(apiKey, resource, params, fetcher) {
	const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
	for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
	url.searchParams.set('key', apiKey.trim());
	let response;
	try {
		response = await fetcher(url);
	} catch {
		throw new Error(`YouTube ${resource} failed: network`);
	}
	if (!response.ok) {
		const body = await response.json().catch(() => ({}));
		const reported = body.error?.errors?.[0]?.reason;
		const allowed = ['accessNotConfigured', 'keyInvalid', 'quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'ipRefererBlocked', 'forbidden', 'authError', 'insufficientPermissions', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED', 'API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_NOT_FOUND', 'SERVICE_DISABLED', 'CONSUMER_INVALID', 'BILLING_DISABLED', 'RATE_LIMIT_EXCEEDED'];
		const detail = body.error?.details?.map(item => item.reason).find(reason => allowed.includes(reason));
		const reason = detail || (allowed.includes(reported) ? reported : `http_${response.status}`);
		throw new Error(`YouTube ${resource} failed: ${reason}`);
	}
	return response.json();
}

export async function discoverLiveStream(apiKey, fetcher = fetch) {
	const channel = await youtube(apiKey, 'channels', { part: 'id', forHandle: NASA_HANDLE }, fetcher);
	const channelId = channel.items?.[0]?.id;
	if (!channelId) return unavailable('NASA video discovery is temporarily unavailable.');

	const search = await youtube(apiKey, 'search', {
		part: 'snippet',
		channelId,
		eventType: 'live',
		type: 'video',
		maxResults: '25'
	}, fetcher);
	const ids = [...new Set((search.items || []).map(item => item.id?.videoId).filter(Boolean))];
	if (!ids.length) return unavailable('No live station camera is listed on NASA’s channel right now.');

	const videos = await youtube(apiKey, 'videos', {
		part: 'snippet,status',
		id: ids.join(',')
	}, fetcher);
	const live = (videos.items || [])
		.filter(item => item.snippet?.channelId === channelId)
		.filter(item => item.snippet?.liveBroadcastContent === 'live' && item.status?.embeddable === true)
		.filter(item => STATION_TITLE.test(item.snippet.title) && CAMERA_TITLE.test(item.snippet.title))
		.filter(item => !EVENT_TITLE.test(item.snippet.title))
		.sort((a, b) => Number(/high.definition|\bhd\b/i.test(b.snippet.title)) - Number(/high.definition|\bhd\b/i.test(a.snippet.title)))[0];
	if (!live) return unavailable('No embeddable live station camera is listed on NASA’s channel right now.');
	return {
		videoId: live.id,
		embedUrl: null,
		title: live.snippet.title,
		source: 'NASA YouTube',
		status: 'live',
		officialUrl: 'https://www.nasa.gov/live/',
		checkedAt: new Date().toISOString(),
		verifiedAt: new Date().toISOString(),
		note: 'Live station camera verified on NASA’s channel.'
	};
}

export async function refreshLiveStream(env, fetcher = fetch) {
	let result;
	if (!env.YOUTUBE_API_KEY) {
		result = unavailable('Video discovery is temporarily unavailable.');
	} else {
		try {
			result = await discoverLiveStream(env.YOUTUBE_API_KEY, fetcher);
		} catch (error) {
			console.error('NASA video discovery:', error.message);
			result = unavailable('Video discovery failed. Open NASA Live for the current station view.');
		}
	}
	if (!result.videoId) {
		try {
			const previous = await env.STREAM_STATE.get(STREAM_KEY, 'json');
			result = lastKnownStream(previous, result.checkedAt, result.note) || result;
		} catch { /* discovery can still publish its explicit unavailable result */ }
	}
	await env.STREAM_STATE.put(STREAM_KEY, JSON.stringify(result));
	return result;
}

export async function onRequestGet({ env, request }) {
	const stationOnly = request && new URL(request.url).searchParams.get('view') === 'station';
	try {
		if (!stationOnly) {
			const event = await env.STREAM_STATE?.get(MANUAL_EVENT_KEY, 'json');
			const startsAt = Date.parse(event?.startsAt);
			const expiresAt = Date.parse(event?.expiresAt);
			const officialUrl = event?.officialUrl && new URL(event.officialUrl);
			if (event && /^[\w-]{11}$/.test(event.videoId) && Number.isFinite(startsAt) && Number.isFinite(expiresAt)
				&& startsAt < expiresAt && Date.now() < expiresAt
				&& officialUrl?.protocol === 'https:' && officialUrl.hostname === 'plus.nasa.gov') {
				return json({
					videoId: event.videoId, embedUrl: null,
					title: String(event.title || 'NASA mission coverage').slice(0, 200),
					source: 'NASA+ official event · manual selection',
					status: Date.now() < startsAt ? 'scheduled' : 'event',
					officialUrl: officialUrl.href, checkedAt: event.checkedAt,
					startsAt: event.startsAt, liftoffAt: event.liftoffAt, expiresAt: event.expiresAt,
					manual: true,
					note: String(event.note || 'Official event selected manually; live playback is not independently verified.').slice(0, 500)
				}, { cacheControl: 'no-store' });
			}
		}
	} catch {
		console.error('NASA manual event unavailable; using station discovery state.');
	}
	let state;
	try {
		state = await env.STREAM_STATE?.get(STREAM_KEY, 'json');
	} catch (error) {
		console.error('NASA video state read failed:', error.message);
	}
	if (!state) return json(unavailable('Waiting for the next station video check.', null), { cacheControl: 'no-store' });
	const age = Date.now() - Date.parse(state.checkedAt);
	if (state.status === 'live' && (!Number.isFinite(age) || age > MAX_AGE_MS)) {
		return json(lastKnownStream(state, state.checkedAt, 'Waiting for a fresh station video check.')
			|| unavailable('Waiting for a fresh check of NASA’s live video.', state.checkedAt), { cacheControl: 'no-store' });
	}
	return json(state, { cacheControl: 'no-store' });
}
