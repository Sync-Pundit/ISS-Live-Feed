import { nasaPlusPageUrl, youtubeVideoId } from '../../assets/js/event-model.js';

const MAX_REQUESTS = 4;
const MAX_PAGES = 100;
const MAX_BYTES = 1024 * 1024;
const REFRESH_MS = 60 * 60 * 1000;
const STALE_MS = 75 * 60 * 1000;

function decodeAttribute(value) {
	return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, entity => {
		const named = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' };
		if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
		const hex = /^&#x/i.test(entity);
		const code = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

// Read only the declared main player. Recommendations, scripts, fallback HLS
// URLs and unrelated YouTube links are not evidence for this programme.
export function nasaPlusPlayer(html) {
	const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
	const ids = new Set();
	for (const [tag] of markup.matchAll(/<(?:video|div)\b[^>]*>/gi)) {
		const attributes = {};
		let duplicate = false;
		for (const match of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
			const key = match[1].toLowerCase();
			if (Object.hasOwn(attributes, key)) duplicate = true;
			attributes[key] = decodeAttribute(match[2] ?? match[3]);
		}
		if (attributes.id !== 'main-video' || attributes['data-video-type'] !== 'video/youtube') continue;
		if (duplicate) return null;
		const id = youtubeVideoId(attributes['data-video-url']);
		if (!id) return null;
		ids.add(id);
	}
	return ids.size === 1 ? [...ids][0] : null;
}

async function boundedHtml(response) {
	const invalid = Number(response.headers.get('content-length')) > MAX_BYTES ? 'response_too_large'
		: !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers.get('content-type') || '') ? 'invalid_content_type' : null;
	if (invalid) { await response.body?.cancel(); throw new Error(invalid); }
	if (!response.body) throw new Error('empty_response');
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let size = 0, html = '';
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BYTES) { await reader.cancel(); throw new Error('response_too_large'); }
			html += decoder.decode(value, { stream: true });
		}
		return html + decoder.decode();
	} finally { reader.releaseLock(); }
}

function retryAfter(value, now) {
	const seconds = value !== null && value.trim() !== '' ? Number(value) : NaN;
	const parsed = Number.isFinite(seconds) ? now + Math.max(60, seconds) * 1000 : Date.parse(value);
	return new Date(Number.isFinite(parsed) && parsed > now && parsed < 8.64e15 ? parsed : now + REFRESH_MS).toISOString();
}

export async function refreshNasaPlus(events, previous = {}, fetcher = fetch, now = Date.now()) {
	previous ||= {};
	const urls = [...new Set(events.flatMap(event => event.videos || []).map(video => nasaPlusPageUrl(video.url)).filter(Boolean))];
	const pages = Object.fromEntries(urls.slice(0, MAX_PAGES).map(url => [url, previous.pages?.[url] || { status: 'pending' }]));
	let requests = 0;
	let retryAt = Date.parse(previous.retryAt) > now ? previous.retryAt : null;
	const due = Object.keys(pages).filter(url => !(Date.parse(pages[url].retryAt) > now))
		.sort((a, b) => (Date.parse(pages[a].attemptedAt) || 0) - (Date.parse(pages[b].attemptedAt) || 0));
	for (const url of due) {
		if (retryAt || requests >= MAX_REQUESTS) break;
		const old = pages[url];
		const attemptedAt = new Date(now).toISOString();
		requests += 1;
		try {
			const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(10000),
				headers: { Accept: 'text/html', 'User-Agent': 'ISS-Live-Feed/1.0 (+https://iss.syncpundit.io/)' } });
			if (response.status === 429) {
				retryAt = retryAfter(response.headers.get('retry-after'), now);
				await response.body?.cancel();
				throw new Error('rate_limited');
			}
			if (!response.ok) { await response.body?.cancel(); throw new Error(`upstream_http_${response.status}`); }
			const videoId = nasaPlusPlayer(await boundedHtml(response));
			// A successful page which removes/changes its player invalidates the old
			// association; only transport failures retain last-known evidence.
			pages[url] = { status: videoId ? 'resolved' : 'unsupported', videoId,
				playerUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : null,
				checkedAt: attemptedAt, attemptedAt, retryAt: new Date(now + REFRESH_MS).toISOString() };
		} catch (error) {
			const reason = ['response_too_large', 'invalid_content_type', 'empty_response', 'rate_limited'].includes(error.message)
				|| /^upstream_http_\d+$/.test(error.message) ? error.message : 'upstream_unavailable';
			pages[url] = { ...old, status: old.videoId ? 'stale' : 'unavailable', attemptedAt,
				retryAt: retryAt || new Date(now + REFRESH_MS).toISOString(), error: reason };
			console.warn(JSON.stringify({ event: 'nasa_plus_player_check_failed', reason }));
		}
	}
	return { pages, requests, retryAt, attemptedAt: new Date(now).toISOString(), truncated: urls.length > MAX_PAGES };
}

export function nasaPlusEvents(events, cache, now = Date.now()) {
	return events.map(event => ({ ...event, videos: (event.videos || []).map(video => {
		const pageUrl = nasaPlusPageUrl(video.url);
		if (!pageUrl) return video;
		const page = cache?.pages?.[pageUrl];
		const valid = page?.videoId && youtubeVideoId(page.playerUrl) === page.videoId && Number.isFinite(Date.parse(page.checkedAt));
		const status = valid && (page.status !== 'resolved' || now - Date.parse(page.checkedAt) > STALE_MS) ? 'stale' : page?.status || 'pending';
		return { ...video, videoId: valid ? page.videoId : null, playerResolution: { provider: 'NASA+', pageUrl,
			playerUrl: valid ? page.playerUrl : null, checkedAt: page?.checkedAt || null, status } };
	}) }));
}
