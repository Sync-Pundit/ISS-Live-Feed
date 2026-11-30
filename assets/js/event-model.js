export function safePublicUrl(value) {
	try {
		const url = new URL(value);
		const host = url.hostname.toLowerCase();
		if (url.protocol !== 'https:' || url.username || url.password || !host.includes('.') || host.includes(':') || /^[\d.]+$/.test(host)
			|| /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)
			|| host.endsWith('.local') || host.endsWith('.localhost')) return null;
		return url.href;
	} catch { return null; }
}

export function youtubeVideoId(value) {
	const safe = safePublicUrl(value);
	if (!safe) return null;
	const url = new URL(safe);
	let id;
	if (url.hostname === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
	else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
		id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:live|embed|shorts)\/([^/]+)/)?.[1];
	}
	return /^[\w-]{11}$/.test(id || '') ? id : null;
}

export function nasaPlusPageUrl(value) {
	const safe = safePublicUrl(value);
	if (!safe) return null;
	const url = new URL(safe);
	if (url.hostname !== 'plus.nasa.gov' || url.port || !/^\/(?:scheduled-video|video)\/[a-z0-9-]+\/?$/.test(url.pathname)) return null;
	return `${url.origin}${url.pathname.replace(/\/?$/, '/')}`;
}

export function playableVideoId(video) {
	if (!video?.videoId) return null;
	if (youtubeVideoId(video.url) === video.videoId) return video.videoId;
	const evidence = video.playerResolution;
	const page = nasaPlusPageUrl(video.url);
	return page && evidence?.provider === 'NASA+' && evidence.pageUrl === page
		&& ['resolved', 'stale'].includes(evidence.status) && Number.isFinite(Date.parse(evidence.checkedAt))
		&& youtubeVideoId(evidence.playerUrl) === video.videoId ? video.videoId : null;
}

export function xEmbedSource(value) {
	const safe = safePublicUrl(value);
	if (!safe) return null;
	const url = new URL(safe);
	if (url.port || !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(url.hostname)) return null;
	const broadcast = url.pathname.match(/^\/i\/broadcasts\/([A-Za-z0-9]{1,64})\/?$/);
	if (broadcast) return { kind: 'broadcast', id: broadcast[1], url: `https://x.com/i/broadcasts/${broadcast[1]}` };
	const post = url.pathname.match(/^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{1,20})\/?$/);
	return post ? { kind: 'post', id: post[1], url: `https://x.com/i/web/status/${post[1]}` } : null;
}

export function broadcastState(video, stale = false, now = Date.now()) {
	if (stale || video.playerResolution?.status === 'stale') return 'stale';
	if (Date.parse(video.endAt) <= now) return 'past';
	if (video.previouslyListed || video.archived) return 'unconfirmed';
	if (video.liveReported === true) return 'reported-live';
	if (Date.parse(video.startAt) > now) return 'scheduled';
	return 'unconfirmed';
}

export function formatEventTime(event, locale) {
	if (!event.date) return 'Date to be confirmed';
	const date = new Date(event.date);
	if (!Number.isFinite(date.getTime())) return 'Date to be confirmed';
	const precision = event.precision?.toLowerCase();
	if (precision === 'year') return `${date.getUTCFullYear()} · date to be confirmed`;
	if (precision === 'quarter') return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()} · provisional`;
	if (precision === 'month') return `${date.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })} · date to be confirmed`;
	if (!['second', 'minute', 'hour', 'day'].includes(precision)) return 'Date to be confirmed';
	const options = { year: 'numeric', month: 'short', day: 'numeric' };
	if (precision !== 'day') Object.assign(options, { hour: '2-digit', timeZoneName: 'short', ...(['second', 'minute'].includes(precision) ? { minute: '2-digit' } : {}) });
	return date.toLocaleString(locale, options);
}

export function matchingVideos(event, filters) {
	return event.videos.filter(video => (!filters.language || video.language === filters.language)
		&& (!filters.coverage || video.coverage === filters.coverage)
		&& (!filters.broadcaster || (video.publisher || video.domain) === filters.broadcaster));
}

export function filterEvents(events, filters = {}) {
	const query = String(filters.query || '').trim().toLocaleLowerCase();
	return events.filter(event => {
		if (filters.videosOnly && !event.videos.length) return false;
		if (filters.type && event.category !== filters.type) return false;
		if (filters.from && (!event.date || event.date.slice(0,10) < filters.from)) return false;
		if (filters.to && (!event.date || event.date.slice(0,10) > filters.to)) return false;
		if ((filters.language || filters.coverage || filters.broadcaster) && !matchingVideos(event, filters).length) return false;
		return !query || [event.title, event.description, event.operator, ...(event.countries || []),
			...event.videos.flatMap(video => [video.publisher, video.title, video.languageName])]
			.join(' ').toLocaleLowerCase().includes(query);
	});
}
