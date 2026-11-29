import { getStream } from './api.js';
import { broadcastState, safePublicUrl } from './event-model.js';

let player = null;
let currentVideoId = null;
let currentEmbedUrl = null;
let retryTimer = null;
let pendingVideoId = null;
let selectedBroadcast = null;
let stationOnly = false;
let lastStream = null;
let selectionRevision = 0;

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
	if (player?.loadVideoById) {
		player.loadVideoById(videoId);
		return;
	}
	const host = resetPlayerHost();
	if (!host) return;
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
				setOverlay('', false);
				event.target.mute();
				event.target.playVideo();
			},
			onStateChange: event => {
				if (event.data === window.YT.PlayerState.ENDED) {
					if (selectedBroadcast) setStatus('Video: playback ended');
					else scheduleRefresh('Stream ended. Searching for replacement.');
				}
				if (event.data === window.YT.PlayerState.PLAYING) setOverlay('', false);
			},
			onError: () => {
				setStatus('Video unavailable', 'warn');
				renderNoStreamSource();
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
	showStream(stream);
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
		setOverlay('', false);
	} else if (stream.embedUrl) {
		loadEmbedUrl(stream.embedUrl);
		setOverlay('Fallback channel signal loaded', false);
	} else {
		renderNoStreamSource();
	}
}

export function selectBroadcast(event, video) {
	if (!video.videoId || !safePublicUrl(video.url)) return;
	selectionRevision += 1;
	clearTimeout(retryTimer);
	selectedBroadcast = { eventId: event.id, url: video.url, stream: {
		videoId: video.videoId, embedUrl: null, title: event.title, publisher: video.publisher,
		source: video.publisher || video.domain, officialUrl: video.url, checkedAt: event.checkedAt,
		status: broadcastState(video, event.stale),
		note: `${video.coverage === 'official' ? 'Official' : video.coverage === 'independent' ? 'Independent' : 'Public'} coverage · ${video.languageName}. Live status is source-reported; playback is not independently verified.`
	} };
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
		window.dispatchEvent(new Event('iss-refresh-events'));
		refreshStream('Manual stream refresh');
	});
	for (const [id, station] of [['show-featured', false], ['show-station', true]]) {
		document.getElementById(id)?.addEventListener('click', () => {
			selectionRevision += 1;
			clearTimeout(retryTimer);
			selectedBroadcast = null; stationOnly = station;
			refreshStream(station ? 'Checking station camera' : 'Checking featured coverage');
		});
	}
	window.addEventListener('iss-events-updated', ({ detail }) => {
		if (!selectedBroadcast) return;
		const event = detail.find(item => item.id === selectedBroadcast.eventId);
		const video = event?.videos.find(item => item.url === selectedBroadcast.url);
		if (video) selectBroadcast(event, video);
		else {
			selectedBroadcast.stream.status = 'unconfirmed';
			selectedBroadcast.stream.note = 'This source is no longer in the current schedule. Check the broadcaster for updates.';
			showStream(selectedBroadcast.stream);
		}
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
