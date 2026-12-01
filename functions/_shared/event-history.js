import { nasaPlusEvents } from './nasa-plus.js';

export const GRACE_MS = 24 * 60 * 60 * 1000;
const STALE_MS = 75 * 60 * 1000;
export const preciseDate = event => ['second', 'minute', 'hour', 'day'].includes(event.precision?.toLowerCase()) && Number.isFinite(Date.parse(event.date));
export function archiveBoundary(event) {
 if (!preciseDate(event)) return null;
 const date = Date.parse(event.precision.toLowerCase() === 'day' ? event.date.slice(0,10) + 'T00:00:00Z' : event.date);
 // Day-only dates expire after that entire UTC day, plus the grace period.
 return date + (event.precision.toLowerCase() === 'day' ? 86400000 : 0) + GRACE_MS;
}
export function lifecycle(event, now = Date.now()) {
 if (event.completed === true) return { view: 'archive', reason: 'confirmed_completed' };
 if (archiveBoundary(event) !== null && archiveBoundary(event) <= now) return { view: 'archive', reason: 'dated_grace_elapsed' };
 return { view: preciseDate(event) ? 'upcoming' : 'tentative', reason: null };
}
function meaningful(event) {
 // Verification timestamps and provider edit timestamps alone are not revisions.
 const { checkedAt, lastUpdated, stale, videos, ...metadata } = event;
 return JSON.stringify({ ...metadata, videos: (videos || []).map(video => {
  const { playerResolution, videoId, ...details } = video;
  return details;
 }).sort((a, b) => a.url.localeCompare(b.url)) });
}
export async function persistEvents(db, events, observedAt) {
 for (const event of events) {
  const content = meaningful(event);
  const metadata = JSON.stringify(event);
  const date = event.date || null;
  const search = [event.title, event.description, event.operator, ...(event.countries || [])].join(' ').toLowerCase();
  const statements = [
   db.prepare(`INSERT INTO catalog_changes(event_id,observed_at,metadata)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM catalog_events WHERE id=? AND meaningful=?)`).bind(event.id, observedAt, metadata, event.id, content),
   db.prepare(`INSERT INTO catalog_events(id,source,event_date,precise,completed,title,category,search_text,metadata,meaningful,first_seen,last_seen,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    event_date=excluded.event_date,precise=excluded.precise,completed=excluded.completed,title=excluded.title,
    category=excluded.category,search_text=excluded.search_text,metadata=excluded.metadata,
    updated_at=CASE WHEN catalog_events.meaningful<>excluded.meaningful THEN excluded.updated_at ELSE catalog_events.updated_at END,
    meaningful=excluded.meaningful,last_seen=excluded.last_seen`).bind(event.id,event.id.startsWith('launch:')?'launches':'events',date,
     preciseDate(event)?1:0,event.completed===true?1:0,event.title,event.category,search,metadata,content,observedAt,observedAt,observedAt),
   db.prepare('UPDATE catalog_broadcasts SET listed=0 WHERE event_id=?').bind(event.id)
  ];
  for (const video of event.videos || []) statements.push(db.prepare(`INSERT INTO catalog_broadcasts
   (event_id,url,publisher,language,language_name,coverage,metadata,listed,first_seen,last_seen)
   VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(event_id,url) DO UPDATE SET
   publisher=excluded.publisher,language=excluded.language,language_name=excluded.language_name,coverage=excluded.coverage,
   metadata=excluded.metadata,listed=1,last_seen=excluded.last_seen`).bind(event.id,video.url,video.publisher || video.domain || '',
    video.language || 'und',video.languageName || 'Unspecified',video.coverage || 'unclassified',JSON.stringify(video),observedAt,observedAt));
  // Each event, its links and revision commit atomically, so a retry is idempotent.
  await db.batch(statements);
 }
}
const viewSql = `(CASE WHEN completed=1 OR (precise=1 AND CASE WHEN lower(json_extract(metadata,'$.precision'))='day'
 THEN julianday(substr(event_date,1,10))+2 ELSE julianday(event_date)+1 END <= julianday(?)) THEN 'archive'
 WHEN precise=1 THEN 'upcoming' ELSE 'tentative' END)`;
function day(value, end = false) {
 if (!value) return null;
 if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value) throw new Error('invalid_date');
 return value + (end ? 'T23:59:59.999Z' : 'T00:00:00.000Z');
}
function clean(value, max = 120) { return (value || '').trim().slice(0,max); }
export async function readHistory(db, params, snapshot, now = Date.now()) {
 const storedCoverage=await db.prepare("SELECT value FROM catalog_control WHERE name='persistence'").first();
 const coverage=storedCoverage?JSON.parse(storedCoverage.value):null;
 const view = params.get('view') || 'upcoming';
 if (!['upcoming','tentative','archive'].includes(view)) throw new Error('invalid_view');
 const limit = 24;
 const offset = Number(params.get('offset') || 0);
 if (!Number.isInteger(offset) || offset < 0 || offset > 10000) throw new Error('invalid_offset');
 const values = [new Date(now).toISOString(),view];
 const conditions = [`${viewSql}=?`];
 const from = day(params.get('from')), to = day(params.get('to'),true);
 if (from) { conditions.push('event_date>=?'); values.push(from); }
 if (to) { conditions.push('event_date<=?'); values.push(to); }
 if (from && to && from>to) throw new Error('invalid_date_range');
 const query = clean(params.get('q')).toLowerCase();
 if (query) { conditions.push(`(instr(search_text,?)>0 OR EXISTS(SELECT 1 FROM catalog_broadcasts b WHERE b.event_id=catalog_events.id AND instr(lower(b.publisher),?)>0))`); values.push(query,query); }
 const type = clean(params.get('type'),80);
 if (type) { conditions.push('category=?'); values.push(type); }
 const broadcastConditions = ['b.event_id=catalog_events.id'];
 for (const [param,column] of [['language','language'],['broadcaster','publisher'],['coverage','coverage']]) {
  const value=clean(params.get(param),param==='broadcaster'?253:20);
  if (value) { broadcastConditions.push(`b.${column}=?`); values.push(value); }
 }
 if (params.get('videosOnly') !== 'false' || broadcastConditions.length>1) conditions.push(`EXISTS(SELECT 1 FROM catalog_broadcasts b WHERE ${broadcastConditions.join(' AND ')})`);
 const where=conditions.join(' AND ');
 const result = await db.prepare(`SELECT * FROM catalog_events WHERE ${where}
  ORDER BY COALESCE(event_date,'9999') ${view==='archive'?'DESC':'ASC'},id LIMIT ? OFFSET ?`).bind(...values,limit+1,offset).all();
 const rows=result.results.slice(0,limit), ids=rows.map(row=>row.id);
 const links=ids.length ? await db.prepare(`SELECT * FROM catalog_broadcasts WHERE event_id IN (${ids.map(()=>'?').join(',')}) ORDER BY listed DESC,last_seen DESC,url LIMIT 1001`).bind(...ids).all() : {results:[]};
 const events=rows.map(row=>{
  const event=JSON.parse(row.metadata);
  const source=snapshot?.sources?.[row.source] || coverage?.sources?.[row.source];
  const stale=now-Date.parse(row.last_seen)>STALE_MS || source?.status!=='ok';
  const videos=links.results.slice(0,1000).filter(link=>link.event_id===row.id).map(link=>{
   const video=JSON.parse(link.metadata);
   return {...video,archived:view==='archive',previouslyListed:!link.listed,lastSeen:link.last_seen,
    availability:!link.listed?'Previously listed · availability unknown':view==='archive'?'Replay link · availability unverified':'Source-listed · playback unverified'};
  });
  const enriched=nasaPlusEvents([{...event,videos}],snapshot?.nasaPlus,now)[0];
  // A stored mapping remains dated evidence if it rotates out of current discovery.
  enriched.videos=enriched.videos.map((video,index)=>{
   const stored=videos[index];
   return !snapshot?.nasaPlus?.pages?.[video.playerResolution?.pageUrl] && stored.playerResolution?.checkedAt
    ? {...stored,playerResolution:{...stored.playerResolution,status:'stale'}} : video;
  });
  return {...enriched,stale,firstSeen:row.first_seen,lastSeen:row.last_seen,changedAt:row.updated_at,...lifecycle(event,now),
   archiveReason:lifecycle(event,now).reason};
 });
 const facets=await db.batch([
  db.prepare('SELECT DISTINCT category FROM catalog_events ORDER BY category LIMIT 101'),
  db.prepare('SELECT DISTINCT publisher FROM catalog_broadcasts ORDER BY publisher LIMIT 101'),
  db.prepare('SELECT language,MAX(language_name) AS name FROM catalog_broadcasts GROUP BY language ORDER BY name LIMIT 101'),
  db.prepare("SELECT name,value FROM catalog_control WHERE name IN ('backfill','persistence')")
 ]);
 const backfill=JSON.parse(facets[3].results.find(row=>row.name==='backfill')?.value || 'null');
 const degraded=!coverage || now-Date.parse(coverage.checkedAt)>STALE_MS || coverage.status!=='ok' || links.results.length>1000;
 return {status:degraded?'degraded':'ok',view,events,checkedAt:coverage?.checkedAt || snapshot?.attemptedAt || null,
  lastSuccessfulAt:coverage?.lastSuccessfulAt || null,sources:coverage?.sources || {},
  nextOffset:result.results.length>limit?offset+limit:null,linksTruncated:links.results.length>1000,
  facets:{types:facets[0].results.slice(0,100).map(row=>row.category),broadcasters:facets[1].results.slice(0,100).map(row=>row.publisher),
   languages:facets[2].results.slice(0,100).map(row=>[row.language,row.name]),truncated:facets.slice(0,3).some(r=>r.results.length>100)},
  backfill,
  note:'History retains metadata and source links, not videos. Archive dates do not verify completion or replay availability. '+(backfill ? `Older coverage: ${backfill.from.slice(0,10)} to ${backfill.asOf.slice(0,10)} · ${Object.values(backfill.feeds).reduce((n,feed)=>n+feed.pages,0)} pages indexed${Object.values(backfill.feeds).every(feed=>feed.done)?' · initial pass finished':Object.values(backfill.feeds).some(feed=>feed.capped)?' · page cap reached, coverage incomplete':' · backfill in progress'}${backfill.error?' · latest backfill check failed':''}.` : 'Older coverage has not been backfilled yet.')+(links.results.length>1000?' Broadcast links were truncated; coverage is incomplete.':'')+(facets.slice(0,3).some(r=>r.results.length>100)?' Filter choices are limited to 100 per list.':''),
  attribution:'The Space Devs · Launch Library 2',sourceUrl:'https://thespacedevs.com/llapi'};
}
export async function recordPersistence(db,snapshot) {
 const sources=Object.fromEntries(Object.entries(snapshot.sources).map(([key,value])=>[key,{checkedAt:value.checkedAt || null,attemptedAt:value.attemptedAt,status:value.status,complete:value.complete===true}]));
 const successes=Object.values(sources).map(source=>source.checkedAt).filter(value=>Number.isFinite(Date.parse(value))).sort();
 const value={checkedAt:snapshot.attemptedAt,lastSuccessfulAt:successes.at(-1) || null,
  status:Object.values(sources).every(source=>source.status==='ok' && source.complete)?'ok':'degraded',sources};
 await db.prepare('INSERT INTO catalog_control(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').bind('persistence',JSON.stringify(value)).run();
}

export async function readChanges(db,id) {
 if (!/^(?:launch|event):[\w-]{1,80}$/.test(id || '')) throw new Error('invalid_event_id');
 const rows=await db.prepare('SELECT observed_at,metadata FROM catalog_changes WHERE event_id=? ORDER BY sequence DESC LIMIT 21').bind(id).all();
 return {changes:rows.results.slice(0,20).map(row=>({observedAt:row.observed_at,event:JSON.parse(row.metadata)})),truncated:rows.results.length>20};
}
