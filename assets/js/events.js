import { getEvents } from './api.js';
import { selectBroadcast } from './stream.js';
import { broadcastState, filterEvents, formatEventTime, matchingVideos, safePublicUrl, playableVideoId, xEmbedSource } from './event-model.js';

let catalog = { events: [], status: 'pending' };
let visibleLimit = 12;
let refreshing = false;
let view = 'upcoming';
let listingSequence = 0;
let loading = false;
let filterTimer;
const labels = { 'reported-live': 'Live reported', scheduled: 'Scheduled', past: 'Past coverage window', unconfirmed: 'Live status unconfirmed', stale: 'Status out of date' };

function element(tag, value, className) {
	const node = document.createElement(tag);
	if (value) node.textContent = value;
	if (className) node.className = className;
	return node;
}

function sourceLink(video) {
	const link = element('a', 'Open source', 'event-source-link');
	link.href = safePublicUrl(video.url);
	link.target = '_blank';
	link.rel = 'noopener noreferrer';
	return link;
}

function filters() {
	return { query: document.getElementById('events-search').value,
		type: document.getElementById('events-type').value,
		language: document.getElementById('events-language').value,
		coverage: document.getElementById('events-coverage').value,
		broadcaster: document.getElementById('events-broadcaster').value,
		from: document.getElementById('events-from').value, to: document.getElementById('events-to').value,
		videosOnly: !document.getElementById('events-without-video').checked };
}

function options(id, entries) {
	const select = document.getElementById(id);
	const selected = select.value;
	select.replaceChildren(select.options[0]);
	for (const [value, label] of entries) {
		const option = element('option', label);
		option.value = value;
		select.appendChild(option);
	}
	if (selected && ![...select.options].some(option => option.value === selected)) {
		const option=element('option',selected);option.value=selected;select.appendChild(option);
	}
	select.value = selected;
}

function render() {
	const container = document.getElementById('events-list');
	const selected = filters();
	const matches = filterEvents(catalog.events, selected);
	container.replaceChildren();
	const status = document.getElementById('events-status');
	const state = catalog.status === 'ok' ? 'Schedule available' : catalog.status === 'degraded' ? 'Schedule partly out of date or incomplete'
		: catalog.status === 'pending' ? 'Waiting for the first schedule check' : 'Schedule temporarily unavailable';
	status.textContent = loading ? `Loading ${view} events…` : `${state}. ${matches.length} matching events loaded${catalog.nextOffset !== null && catalog.nextOffset !== undefined ? ' · more available' : ''}.`;
	container.setAttribute('aria-busy',String(loading));
	document.getElementById('events-note').textContent = catalog.note || 'Schedules and broadcasts can change.';
	document.getElementById('events-checked').textContent = catalog.checkedAt
		? `Latest attempt ${new Date(catalog.checkedAt).toLocaleString()}${catalog.lastSuccessfulAt ? ` · Last source success ${new Date(catalog.lastSuccessfulAt).toLocaleString()}` : ''}` : 'Not checked yet';
	if (!matches.length) {
		container.appendChild(element('p', catalog.status === 'pending' || catalog.status === 'unavailable'
			? 'The schedule is not available yet. Featured coverage and the station view remain separate.'
			: catalog.status === 'degraded' ? 'No matches in the currently available records. Some coverage is missing or out of date.'
				: 'No matching broadcasts in this catalog. Try another search, or include events without a published video.', 'event-empty'));
	}
	for (const event of matches.slice(0, visibleLimit)) {
		const card = element('article', null, 'event-card');
		card.appendChild(element('p', [event.category, event.operator].filter(Boolean).join(' · '), 'event-category'));
		card.appendChild(element('h3', event.title));
		card.appendChild(element('p', formatEventTime(event), 'event-time'));
		if (event.lastUpdated) card.appendChild(element('small', `Source updated ${new Date(event.lastUpdated).toLocaleDateString()}`, 'event-source-updated'));
		if (event.archiveReason) card.appendChild(element('p',event.archiveReason === 'confirmed_completed' ? 'Upstream reports completed' : 'Dated event · 24-hour grace elapsed · completion unconfirmed','event-archive-reason'));
		if (event.stale) card.appendChild(element('p', 'Schedule out of date · check the broadcaster', 'event-stale'));
		const videos = matchingVideos(event, selected);
		if (!videos.length) card.appendChild(element('p', 'A video link has not been published in this catalog.', 'event-empty'));
		for (const video of videos) {
			if (!safePublicUrl(video.url)) continue;
			const row = element('div', null, 'event-broadcast');
			const details = element('div');
			details.appendChild(element('strong', video.publisher || video.domain));
			const coverage = video.coverage === 'official' ? 'Official' : video.coverage === 'independent' ? 'Independent' : 'Public source';
			details.appendChild(element('span', `${coverage} · ${video.languageName} · ${labels[broadcastState(video, event.stale)]}`, 'event-broadcast-meta'));
			details.appendChild(element('small', video.domain));
			if (video.availability) details.appendChild(element('small',video.availability));
			row.appendChild(details);
			const actions = element('div', null, 'event-actions');
			const xSource = xEmbedSource(video.url);
			if (playableVideoId(video) || xSource) {
				const xLabel = xSource?.kind === 'post' ? 'Load X post' : 'Load X player';
				const button = element('button', xSource ? xLabel : 'Watch here', 'control-button');
				button.type = 'button';
				if (xSource) {
					button.dataset.xEventId = event.id;
					button.dataset.xSourceUrl = xSource.url;
				}
				button.setAttribute('aria-label', `${xSource ? `${xLabel} for` : 'Watch'} ${event.title} with ${video.publisher || video.domain}`);
				button.addEventListener('click', () => {
					selectBroadcast(event, video);
					document.getElementById(xSource ? 'x-broadcast-panel' : 'signal').scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
				});
				actions.appendChild(button);
			}
			if (xSource) details.appendChild(element('small', 'Loading shares browser and page information with X.'));
			actions.appendChild(sourceLink(video));
			row.appendChild(actions);
			card.appendChild(row);
		}
		const history=element('details',null,'event-history');
		history.appendChild(element('summary','Recorded changes'));
		history.addEventListener('toggle',async()=>{
			if (!history.open || history.dataset.loaded) return;
			history.dataset.loaded='true';
			const content=element('p','Loading changes…');history.appendChild(content);
			const result=await getEvents({changes:event.id});
			content.textContent=result.changes?.length ? '' : 'Change history is temporarily unavailable.';
			if (result.changes?.length) {
				const list=element('ul');
				for(const change of result.changes) list.appendChild(element('li',`${new Date(change.observedAt).toLocaleString()} · ${change.event.title} · ${formatEventTime(change.event)} · ${change.event.videos.length} source links`));
				history.appendChild(list);
				if(result.truncated) history.appendChild(element('p','Showing the 20 most recent changes.'));
			}
		});
		card.appendChild(history);
		container.appendChild(card);
	}
	document.getElementById('events-more').hidden = matches.length <= visibleLimit && (catalog.nextOffset === null || catalog.nextOffset === undefined);
	document.getElementById('events-more').disabled = loading;
}

function listingParams(offset = 0) {
 const selected=filters();
 return {view,q:selected.query,type:selected.type,language:selected.language,coverage:selected.coverage,
  broadcaster:selected.broadcaster,from:selected.from,to:selected.to,videosOnly:String(selected.videosOnly),offset:String(offset)};
}
async function loadListing(append = false) {
 const sequence=++listingSequence;
 const params=listingParams(append ? catalog.nextOffset : 0);
 if (params.from && params.to && params.from>params.to) {loading=false;catalog={status:'degraded',events:[],note:'Choose a From date on or before the Through date.'};render();return;}
 loading=true;render();
 const next=await getEvents(params);
 if(sequence!==listingSequence) return;
 loading=false;
 if(next.status==='unavailable') {
  catalog={status:'unavailable',events:[],note:next.note || 'History is temporarily unavailable. Current video playback continues.'};
 } else {
  const events=Array.isArray(next.events)?next.events:[];
  catalog={...next,events:append?[...new Map([...catalog.events,...events].map(event=>[event.id,event])).values()]:events};
  const facets=next.facets;
  if(facets) {
   options('events-type',facets.types.map(value=>[value,value]));
   options('events-language',facets.languages);
   options('events-broadcaster',facets.broadcasters.map(value=>[value,value]));
  }
 }
 visibleLimit=catalog.events.length;render();
}
async function refresh() {
 if(refreshing) return;
 refreshing=true;
 try {
  // Automatic video candidates always come from the current schedule, never
  // from an archive page or the visitor's filters.
  const current=await getEvents();
  if(current.status!=='unavailable' || current.events?.length) window.dispatchEvent(new CustomEvent('iss-events-updated',{detail:current.events || []}));
  await loadListing();
 } finally {refreshing=false;}
}
export async function initEvents() {
 for(const button of document.querySelectorAll('[data-event-view]')) button.addEventListener('click',()=>{
  view=button.dataset.eventView;
  for(const item of document.querySelectorAll('[data-event-view]')) item.setAttribute('aria-pressed',String(item===button));
  document.getElementById('events-view-note').textContent=view==='archive'
   ? 'Completed events and precisely dated events past their grace window. Replay links may be unavailable; older coverage is still being indexed.'
   :view==='tentative'?'Missions with provisional or unknown dates. Old source edits and missing feed records do not mean completed.'
   :'Dated missions and broadcasts, including the 24-hour grace window.';
  loadListing();
 });
 for(const id of ['events-search','events-type','events-language','events-coverage','events-broadcaster','events-from','events-to','events-without-video']) {
  document.getElementById(id).addEventListener(id==='events-search'?'input':'change',()=>{
   clearTimeout(filterTimer);filterTimer=setTimeout(()=>loadListing(),id==='events-search'?250:0);
  });
 }
 document.getElementById('events-more').addEventListener('click',()=>loadListing(true));
 window.addEventListener('iss-refresh-events',refresh);
 setInterval(()=>{if(document.visibilityState==='visible')refresh();},2*60*1000);
 return refresh();
}
