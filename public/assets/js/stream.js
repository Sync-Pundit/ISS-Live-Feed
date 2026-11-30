import { getStream } from './api.js';
import { broadcastState, safePublicUrl, playableVideoId, xEmbedSource } from './event-model.js';
import { openXEmbed, closeXEmbed, updateXEmbed } from './x-embed.js';

let player = null;
let currentVideoId = null;
let currentEmbedUrl = null;
let retryTimer = null;
let pendingVideoId = null;
let selectedBroadcast = null;
let stationOnly = false;
let lastStream = null;
let selectionRevision = 0;
let preferredStream = null;
let initialLookupComplete = false;
let catalogEvents = [];
let playerRevision = 0;
const failedSources = new Map();
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

function streamKey(stream) {
	return stream?.videoId ? `video:${stream.videoId}` : stream?.embedUrl ? `embed:${stream.embedUrl}` : null;
}

function canTryStream(stream) {
	const key = streamKey(stream);
	return Boolean(key) && (failedSources.get(key) || 0) <= Date.now();
}

function broadcastStream(event, video) {
	return {
		videoId: video.videoId, embedUrl: null, title: event.title, publisher: video.publisher,
		source: video.publisher || video.domain, officialUrl: video.url, checkedAt: event.checkedAt,
		eventId: event.id, status: broadcastState(video, event.stale),
		note: `${video.coverage === 'official' ? 'Official' : video.coverage === 'independent' ? 'Independent' : 'Public'} coverage · ${video.languageName || 'Unspecified language'}. Live status is source-reported; playback is not independently verified.`
	};
}

function candidates() {
	const rank = { 'reported-live': 0, unconfirmed: 1, stale: 2, past: 3, scheduled: 4 };
	const broadcasts = catalogEvents.flatMap(event => (event.videos || []).flatMap(video => {
		if (!playableVideoId(video)) return [];
		return [{ ...broadcastStream(event, video), date: video.startAt || event.date }];
	})).sort((a, b) => (rank[a.status] ?? 5) - (rank[b.status] ?? 5)
		|| Math.abs(Date.parse(a.date) - Date.now()) - Math.abs(Date.parse(b.date) - Date.now()));
	const sameEvent = selectedBroadcast ? broadcasts.filter(stream => stream.eventId === selectedBroadcast.eventId) : [];
	const seen = new Set();
	return [selectedBroadcast?.stream, ...sameEvent, preferredStream, ...broadcasts].filter(stream => {
		const key = streamKey(stream);
		if (!key || seen.has(key)) return false;
		seen.add(key);
		if (!canTryStream(stream)) return false;
		failedSources.delete(key);
		return true;
	});
}

function showAvailableStream(preserveCurrent = false) {
	const available = candidates();
	const currentKey = streamKey(lastStream);
	if (preserveCurrent && (currentVideoId || pendingVideoId || currentEmbedUrl)
		&& (failedSources.get(currentKey) || 0) <= Date.now()) {
		const current = available.find(stream => streamKey(stream) === currentKey);
		showStream(current || { ...lastStream, status: 'unconfirmed',
			note: 'Video retained while the latest source check is unavailable. Current live status is unconfirmed.' });
		return true;
	}
	if (available.length) {
		const stream = available[0];
		showStream(stream === selectedBroadcast?.stream || stream === preferredStream ? stream : {
			...stream, note: `Showing an alternative broadcast. ${stream.note}`
		});
		return true;
	}
	if (lastStream || preferredStream) updateStreamUi(lastStream || preferredStream);
	setStatus('Video: unavailable', 'warn');
	renderNoStreamSource();
	return false;
}

function rejectCurrentStream() {
	const key = streamKey(lastStream);
	if (key) failedSources.set(key, Date.now() + FAILURE_COOLDOWN_MS);
	clearTimeout(retryTimer);
	if (!showAvailableStream()) scheduleRefresh('Checking for another broadcast');
}

function setStatus(label, mode = 'muted') {
	const pill = document.getElementById('stream-status');
	pill.className = `status-pill ${mode}`.trim();
	pill.innerHTML = `<span class="pulse"></span>${label}`;
}

function setOverlay(message, show = true) {
	const overlay = document.getElementById('video-overlay');
	if (!overlay) return;
	overlay.classList.toggle('hidden', !show);
	if (show) overlay.innerHTML = `<span class="loader-dot"></span><span>${message}</span>`;
}

function updateStreamUi(stream) {
	document.getElementById('stream-title').textContent = stream.title || 'ISS live stream';
	document.getElementById('stream-source').textContent = stream.source ? `source ${stream.source}` : 'source unknown';
	document.getElementById('stream-checked').textContent = stream.checkedAt ? `checked ${new Date(stream.checkedAt).toLocaleTimeString()}` : 'not checked';
	document.getElementById('stream-note').textContent = stream.note || (stream.degraded ? 'Using fallback while discovery is degraded.' : 'Auto-discovery is active.');
	const official = document.getElementById('stream-official');
	if (official) {
		const safe = safePublicUrl(stream.officialUrl);
		const url = safe && new URL(safe);
		official.href = safe || 'https://www.nasa.gov/live/';
		official.textContent = url?.hostname === 'plus.nasa.gov' ? 'Watch this event on NASA+' : `Open ${stream.publisher || url?.hostname || 'NASA'}`;
	}
}

function resetPlayerHost() {
	const host = document.getElementById('yt-player');
	if (!host) return null;
	playerRevision += 1;
	if (player?.destroy) player.destroy();
	player = null;
	host.replaceChildren();
	return host;
}

function loadEmbedUrl(embedUrl) {
	if (!embedUrl || currentEmbedUrl === embedUrl) return false;
	pendingVideoId = null;
	currentEmbedUrl = embedUrl;
	currentVideoId = null;
	const host = resetPlayerHost();
	if (!host) return false;
	const iframe = document.createElement('iframe');
	iframe.src = embedUrl;
	iframe.title = 'ISS live fallback stream';
	iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
	iframe.referrerPolicy = 'strict-origin-when-cross-origin';
	iframe.allowFullscreen = true;
	host.appendChild(iframe);
	return true;
}

function loadVideo(videoId) {
	if (!videoId) return;
	if (!window.YT?.Player) {
		pendingVideoId = videoId;
		setOverlay('Waiting for video player');
		return;
	}
	if (player && currentVideoId === videoId) return;
	currentEmbedUrl = null;
	currentVideoId = videoId;
	const host = resetPlayerHost();
	if (!host) return;
	const revision = playerRevision;
	const target = document.createElement('div');
	host.appendChild(target);
	player = new window.YT.Player(target, {
		videoId,
		playerVars: {
			autoplay: 1,
			mute: 1,
			rel: 0,
			playsinline: 1,
			modestbranding: 1,
			origin: window.location.origin
		},
		events: {
			onReady: event => {
				if (revision !== playerRevision) return;
				setOverlay('', false);
				event.target.mute();
				event.target.playVideo();
			},
			onStateChange: event => {
				if (revision !== playerRevision) return;
				if (event.data === window.YT.PlayerState.ENDED) {
					rejectCurrentStream();
				}
				if (event.data === window.YT.PlayerState.PLAYING) setOverlay('', false);
			},
			onError: () => {
				if (revision !== playerRevision) return;
				rejectCurrentStream();
			}
		}
	});
}

function renderNoStreamSource() {
	pendingVideoId = null;
	currentVideoId = null;
	currentEmbedUrl = null;
	const host = resetPlayerHost();
	if (host) host.innerHTML = '<div class="video-empty"><span class="video-empty-orbit" aria-hidden="true"></span><span class="video-empty-kicker">OFF AIR HERE / EARTH STILL IN MOTION</span><strong>The view is between signals.</strong><p>The tracker remains live. NASA hosts the current station video and mission coverage.</p><a href="https://www.nasa.gov/live/" target="_blank" rel="noopener noreferrer">Watch on NASA ↗</a></div>';
	const link = host?.querySelector('a');
	if (link && safePublicUrl(lastStream?.officialUrl)) {
		link.href = lastStream.officialUrl;
		link.textContent = 'Open broadcast at source';
		host.querySelector('p').textContent = 'This video cannot play here. You can still open the selected broadcaster directly.';
	}
	setOverlay('', false);
}

async function refreshStream(reason = 'Refreshing stream metadata', showProgress = true) {
	if (showProgress) setOverlay(reason, true);
	const revision = selectionRevision;
	const stream = selectedBroadcast?.stream || await getStream(stationOnly ? 'station' : '');
	if (revision !== selectionRevision) return stream;
	initialLookupComplete = true;
	if (!selectedBroadcast) preferredStream = stream;
	const replaceExpiredManual = !selectedBroadcast && lastStream?.manual
		&& Date.parse(lastStream.expiresAt) <= Date.now() && canTryStream(preferredStream);
	const replaceWithManual = !selectedBroadcast && preferredStream?.manual && canTryStream(preferredStream)
		&& Date.parse(preferredStream.expiresAt) > Date.now()
		&& streamKey(preferredStream) !== streamKey(lastStream);
	showAvailableStream(!(replaceExpiredManual || replaceWithManual));
	return stream;
}

function showStream(stream) {
	lastStream = stream;
	updateStreamUi(stream);
	const mode = stream.status === 'live' ? 'good' : stream.status === 'fallback' ? 'warn' : 'muted';
	const labels = { event: 'mission coverage', 'reported-live': 'live reported', past: 'past coverage window', unconfirmed: 'live status unconfirmed', stale: 'status out of date' };
	setStatus(`Video: ${labels[stream.status] || stream.status || 'unavailable'}`, mode);
	if (stream.status === 'fallback' && stream.embedUrl) {
		loadEmbedUrl(stream.embedUrl);
		setOverlay('Fallback channel signal loaded', false);
	} else if (stream.videoId) {
		loadVideo(stream.videoId);
		if (!pendingVideoId) setOverlay('', false);
	} else if (stream.embedUrl) {
		loadEmbedUrl(stream.embedUrl);
		setOverlay('Fallback channel signal loaded', false);
	} else {
		renderNoStreamSource();
	}
}

export function selectBroadcast(event, video) {
	if (xEmbedSource(video.url)) { openXEmbed(event, video); return; }
	if (!playableVideoId(video)) return;
	closeXEmbed();
	selectionRevision += 1;
	clearTimeout(retryTimer);
	catalogEvents = [event, ...catalogEvents.filter(item => item.id !== event.id)];
	selectedBroadcast = { eventId: event.id, url: video.url, stream: broadcastStream(event, video) };
	failedSources.delete(streamKey(selectedBroadcast.stream));
	showStream(selectedBroadcast.stream);
}

function scheduleRefresh(reason) {
	setStatus('Stream: searching', 'warn');
	setOverlay(reason, true);
	clearTimeout(retryTimer);
	retryTimer = setTimeout(() => refreshStream(reason), 3500);
}

export async function initStream() {
	document.getElementById('refresh-stream')?.addEventListener('click', () => {
		failedSources.clear();
		window.dispatchEvent(new Event('iss-refresh-events'));
		refreshStream('Manual stream refresh');
	});
	for (const [id, station] of [['show-featured', false], ['show-station', true]]) {
		document.getElementById(id)?.addEventListener('click', () => {
			closeXEmbed();
			selectionRevision += 1;
			clearTimeout(retryTimer);
			selectedBroadcast = null; stationOnly = station;
			const revision = selectionRevision;
			getStream(station ? 'station' : '').then(stream => {
				if (revision !== selectionRevision) return;
				initialLookupComplete = true;
				preferredStream = stream;
				showAvailableStream(!canTryStream(stream));
			});
		});
	}
	window.addEventListener('iss-events-updated', ({ detail }) => {
		catalogEvents = Array.isArray(detail) ? detail : [];
		updateXEmbed(catalogEvents);
		if (selectedBroadcast) {
			const event = catalogEvents.find(item => item.id === selectedBroadcast.eventId);
			const video = event?.videos.find(item => item.url === selectedBroadcast.url);
			if (video) selectedBroadcast.stream = broadcastStream(event, video);
			else {
				selectedBroadcast.stream.status = 'unconfirmed';
				selectedBroadcast.stream.note = 'This source is no longer in the current schedule. Check the broadcaster for updates.';
			}
		}
		if (initialLookupComplete || selectedBroadcast) showAvailableStream(true);
	});
	setInterval(() => {
		if (document.visibilityState === 'visible') refreshStream('Checking station video', false);
	}, 2 * 60 * 1000);
	window.onYouTubeIframeAPIReady = () => {
		if (!pendingVideoId) return;
		const videoId = pendingVideoId;
		pendingVideoId = null;
		loadVideo(videoId);
	};
	return refreshStream('Checking station video');
}
