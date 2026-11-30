import { xEmbedSource, broadcastState } from './event-model.js';

const WIDGETS_URL = 'https://platform.x.com/widgets.js';
const LOAD_TIMEOUT_MS = 20000;
let libraryPromise = null;
let boundLibrary = null;
let active = null;

function loadLibrary() {
	if (window.twttr?.widgets?.load && window.twttr?.events?.bind) return Promise.resolve(window.twttr);
	if (libraryPromise) return libraryPromise;
	libraryPromise = new Promise((resolve, reject) => {
		const script = document.createElement('script');
		let done = false;
		const timer = setTimeout(() => finish(new Error('widgets_timeout')), LOAD_TIMEOUT_MS);
		function finish(error) {
			if (done) return;
			done = true;
			clearTimeout(timer);
			script.onload = script.onerror = null;
			if (error) { script.remove(); reject(error); }
			else resolve(window.twttr);
		}
		script.src = WIDGETS_URL;
		script.async = true;
		script.referrerPolicy = 'strict-origin-when-cross-origin';
		script.onload = () => {
			const ready = () => {
				if (window.twttr?.widgets?.load && window.twttr?.events?.bind) finish();
				else finish(new Error('widgets_unavailable'));
			};
			if (window.twttr?.widgets?.load) ready();
			else if (window.twttr?.ready) window.twttr.ready(ready);
			else finish(new Error('widgets_unavailable'));
		};
		script.onerror = () => finish(new Error('widgets_unavailable'));
		document.head.appendChild(script);
	}).catch(error => { libraryPromise = null; throw error; });
	return libraryPromise;
}

function isCurrent(session) { return active === session && !session.failed; }

function hasOfficialFrame(session) {
	const frames = session.mount.querySelectorAll('iframe');
	return [...frames].some(frame => {
		try {
			const url = new URL(frame.src);
			return url.protocol === 'https:' && !url.port && !url.username && !url.password
				&& (['platform.x.com', 'platform.twitter.com'].includes(url.hostname)
					|| (session.source.kind === 'broadcast' && url.hostname === 'studio.x.com'
						&& url.pathname === `/embed/broadcast/${session.source.id}`));
		} catch { return false; }
	});
}

function rendered(session) {
	if (!isCurrent(session) || session.rendered || !hasOfficialFrame(session)) return;
	session.rendered = true;
	clearTimeout(session.timer);
	session.observer.disconnect();
	session.status.textContent = session.source.kind === 'broadcast'
		? 'X player opened. Use its controls; playback has not been independently verified.'
		: 'X embed loaded. Use its player controls; playback has not been independently verified.';
	session.retry.hidden = session.source.kind !== 'broadcast';
}

function failed(session) {
	if (!isCurrent(session) || session.rendered) return;
	session.failed = true;
	clearTimeout(session.timer);
	session.observer.disconnect();
	if (hasOfficialFrame(session)) {
		session.status.textContent = 'X embed requested; playback could not be confirmed. Open the source if it cannot play.';
	} else {
		session.mount.replaceChildren();
		session.status.textContent = 'X could not load here. Open the source, retry, or choose another broadcaster.';
	}
	session.retry.hidden = false;
}

export function closeXEmbed({ restoreFocus = false } = {}) {
	const session = active;
	active = null;
	if (!session) return;
	clearTimeout(session.timer);
	session.observer.disconnect();
	session.mount.replaceChildren();
	session.root.replaceChildren();
	session.panel.hidden = true;
	if (restoreFocus) {
		const replacement = [...document.querySelectorAll('button[data-x-event-id][data-x-source-url]')]
			.find(button => button.dataset.xEventId === session.eventId && button.dataset.xSourceUrl === session.source.url
				&& button.isConnected && !button.disabled);
		const original = !session.missingSource && session.returnFocus?.isConnected ? session.returnFocus : null;
		(replacement || original || document.getElementById('events-search'))?.focus();
	}
}

function sourceDetails(session) {
	const { event, video, missingSource } = session;
	const labels = { 'reported-live': 'Live reported by source', scheduled: 'Scheduled coverage', past: 'Past coverage window',
		unconfirmed: 'Live status unconfirmed', stale: 'Source status out of date' };
	const stale = event.stale || !Number.isFinite(Date.parse(event.checkedAt)) || Date.now() - Date.parse(event.checkedAt) > 75 * 60000;
	document.getElementById('x-broadcast-title').textContent = event.title || 'Selected X broadcast';
	document.getElementById('x-broadcast-meta').textContent = missingSource ? 'X · Source no longer listed in the current schedule'
		: `${video.publisher || 'X'} · ${labels[broadcastState(video, stale)]}`;
}

export function updateXEmbed(events) {
	if (!active) return;
	const event = events.find(event => event.id === active.eventId);
	const video = event?.videos?.find(video => xEmbedSource(video.url)?.url === active.source.url);
	if (event) active.event = event;
	if (video) active.video = video;
	active.missingSource = !video;
	sourceDetails(active);
}

// Called only by an explicit viewer action. Catalog refreshes never load X.
export function openXEmbed(event, video) {
	const source = xEmbedSource(video?.url);
	const panel = document.getElementById('x-broadcast-panel');
	if (!source || !panel) return false;
	if (active?.source.url === source.url && active.eventId === event.id && !active.failed) {
		active.event = event;
		active.video = video;
		active.missingSource = false;
		sourceDetails(active);
		panel.focus({ preventScroll: true });
		return true;
	}
	return startXEmbed({ source, panel, event, video, returnFocus: document.activeElement, missingSource: false });
}

function startXEmbed({ source, panel, event, video, returnFocus, missingSource }) {
	closeXEmbed();
	const session = { source, panel, event, video, eventId: event.id, missingSource,
		root: document.getElementById('x-broadcast-mount'), mount: document.createElement('div'),
		status: document.getElementById('x-broadcast-status'), retry: document.getElementById('x-broadcast-retry'),
		returnFocus, rendered: false, failed: false };
	active = session;
	session.root.replaceChildren(session.mount);
	session.observer = new MutationObserver(() => {
		if (isCurrent(session) && !session.rendered && hasOfficialFrame(session))
			session.status.textContent = 'X embed requested. Waiting for X to finish loading; playback is unverified.';
	});
	session.observer.observe(session.mount, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
	session.timer = setTimeout(() => failed(session), LOAD_TIMEOUT_MS);
	session.status.textContent = 'Loading the official X embed…';
	session.retry.hidden = true;
	session.retry.onclick = () => {
		if (active !== session) return;
		startXEmbed({ source: session.source, panel: session.panel, event: session.event, video: session.video,
			returnFocus: session.returnFocus, missingSource: session.missingSource });
	};
	document.getElementById('x-broadcast-close').onclick = () => closeXEmbed({ restoreFocus: true });
	document.getElementById('x-broadcast-source').href = source.url;
	sourceDetails(session);
	panel.hidden = false;
	panel.focus({ preventScroll: true });
	if (source.kind === 'broadcast') {
		// This is the official iframe route generated by X's deployed broadcast
		// widget. Keep the provider's player intact, without the legacy wrapper.
		const iframe = document.createElement('iframe');
		iframe.src = `https://studio.x.com/embed/broadcast/${source.id}?dnt=true`;
		iframe.className = 'x-broadcast-player';
		iframe.title = `X broadcast: ${event.title || source.id}`;
		iframe.referrerPolicy = 'strict-origin-when-cross-origin';
		iframe.allow = 'fullscreen; picture-in-picture; encrypted-media';
		iframe.allowFullscreen = true;
		iframe.onload = () => rendered(session);
		iframe.onerror = () => failed(session);
		session.mount.appendChild(iframe);
		return true;
	}
	loadLibrary().then(library => {
		if (!isCurrent(session)) return;
		if (boundLibrary !== library) {
			library.events.bind('rendered', event => {
				if (active && event?.target && active.mount.contains(event.target)) rendered(active);
			});
			boundLibrary = library;
		}
		// Construct the documented markup ourselves; never inject oEmbed HTML or
		// provider-supplied scripts into the console.
		const quote = document.createElement('blockquote');
		quote.className = 'twitter-tweet';
		quote.setAttribute('data-dnt', 'true');
		quote.setAttribute('data-theme', document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
		quote.setAttribute('data-conversation', 'none');
		const link = document.createElement('a');
		link.href = source.url;
		link.textContent = 'Open broadcast on X';
		link.target = '_blank';
		link.rel = 'noopener noreferrer';
		quote.appendChild(link);
		session.mount.appendChild(quote);
		return library.widgets.load(session.mount);
	}).catch(() => failed(session));
	return true;
}
