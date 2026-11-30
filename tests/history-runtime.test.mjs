import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const temporary=await mkdtemp(path.join(tmpdir(),'iss-history-'));
process.env.XDG_CONFIG_HOME=temporary;
const bundle=await build({entryPoints:['tests/fixtures/history-runtime.js'],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'});
const mf=new Miniflare({workers:[{config:{name:'iss-history-test',compatibilityDate:'2026-06-20',env:{EVENT_HISTORY:{type:'d1',id:'local-history'}},
 manifest:{mainModule:'main.js',modules:{'main.js':{type:'esm',contents:bundle.outputFiles[0].text}}}}}]});
const db=await mf.getD1Database('EVENT_HISTORY');
await db.exec((await readFile('migrations/0001_event_history.sql','utf8')).replace(/\n/g,' '));
test.after(async()=>{await mf.dispose();await rm(temporary,{recursive:true,force:true});});
async function run(input) { const r=await mf.dispatchFetch('https://test.invalid/',{method:'POST',body:JSON.stringify(input)});assert.equal(r.status,200,await r.clone().text());return r.json(); }
const now=Date.parse('2026-11-30T20:00:00Z'), at=new Date(now).toISOString();
const video={url:'https://youtu.be/p60kliiJUTs',videoId:'p60kliiJUTs',publisher:'NASA',language:'en',languageName:'English',coverage:'official'};
const event=(id,extra={})=>({id:'event:'+id,title:id,category:'Docking',date:'2026-12-01T10:00:00Z',precision:'Minute',checkedAt:at,completed:false,videos:[video],...extra});
async function clear() { await db.exec('DELETE FROM catalog_broadcasts; DELETE FROM catalog_events; DELETE FROM catalog_changes; DELETE FROM catalog_control;'); }

test('D1 retains stable IDs, meaningful revisions, removed links and idempotent retries',async()=>{
 await clear();
 const first=event('stable');await run({action:'persist',events:[first],at});
 await run({action:'persist',events:[{...first,checkedAt:'2026-11-30T20:30:00Z',lastUpdated:'2026-11-30T20:30:00Z'}],at:'2026-11-30T20:30:00Z'});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM catalog_changes').first()).n,1);
 const changed={...first,title:'New mission title',videos:[]};
 await run({action:'persist',events:[changed],at});await run({action:'persist',events:[changed],at});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM catalog_events').first()).n,1);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM catalog_changes').first()).n,2);
 const result=await run({action:'read',params:{view:'upcoming',broadcaster:'NASA',language:'en'},now});
 assert.equal(result.events[0].title,'New mission title');assert.equal(result.events[0].videos[0].previouslyListed,true);
 assert.match(result.events[0].videos[0].availability,/unknown/);
});

test('archive honors precise dates plus grace; tentative dates and absent records are not completion',async()=>{
 await clear();
 const items=[event('past',{date:'2026-11-28T10:00:00Z'}),event('day',{date:'2026-11-29T00:00:00Z',precision:'Day'}),
  event('tentative',{date:'2026-01-01T00:00:00Z',precision:'Year'}),event('confirmed',{completed:true,date:null,precision:'Unknown'})];
 await run({action:'persist',events:items,at});
 let r=await run({action:'read',params:{view:'archive'},now});
 assert.deepEqual(new Set(r.events.map(e=>e.id)),new Set(['event:past','event:confirmed']));
 assert.equal(r.events.find(e=>e.id==='event:past').completed,false);
 assert.equal(r.events.find(e=>e.id==='event:past').archiveReason,'dated_grace_elapsed');
 r=await run({action:'read',params:{view:'tentative'},now});assert.equal(r.events[0].id,'event:tentative');
 r=await run({action:'read',params:{view:'upcoming'},now});assert.equal(r.events[0].id,'event:day');
 const before=await db.prepare("SELECT metadata,last_seen FROM catalog_events WHERE id='event:tentative'").first();
 await run({action:'cycle',failure:'events',now:now+3600000});
 const after=await db.prepare("SELECT metadata,last_seen FROM catalog_events WHERE id='event:tentative'").first();
 assert.deepEqual(after,before);
});

test('shared request ceiling, failed-feed priority, backfill cooldown and durable cursors',async()=>{
 await clear();
 let r=await run({action:'cycle',now});assert.equal(r.calls.length,3);assert.match(r.calls[2],/launches\/previous/);
 const first=JSON.parse((await db.prepare("SELECT value FROM catalog_control WHERE name='backfill'").first()).value);
 assert.equal(first.feeds.launches.done,true);
 r=await run({action:'cycle',now:now+1800000});assert.equal(r.calls.length,3);assert.match(r.calls[2],/events\/previous/);
 await clear();r=await run({action:'cycle',now,incomplete:true});assert.equal(r.calls.length,4);assert.ok(!r.calls.some(u=>u.includes('/previous/')));
 await clear();r=await run({action:'cycle',now,rateLimit:true});assert.equal(r.calls.length,3);
 const retry=await run({action:'cycle',now:now+1800000,previous:r.snapshot});assert.equal(retry.calls.length,0);
});

test('filters match the same broadcaster/language, validate dates and paginate bounded history',async()=>{
 await clear();const records=Array.from({length:30},(_,i)=>event('mission-'+String(i).padStart(2,'0')));
 await run({action:'persist',events:records,at});
 let r=await run({action:'read',params:{view:'upcoming',q:'mission',from:'2026-12-01',to:'2026-12-01'},now});
 assert.equal(r.events.length,24);assert.equal(r.nextOffset,24);
 r=await run({action:'read',params:{view:'upcoming',offset:'24'},now});assert.equal(r.events.length,6);assert.equal(r.nextOffset,null);
 r=await run({action:'read',params:{view:'upcoming',broadcaster:'NASA',language:'ru'},now});assert.equal(r.events.length,0);
 assert.ok(r.facets.broadcasters.includes('NASA'));
});


test('durable spacing prevents duplicate cron work and KV-free cooldown bypasses',async()=>{
 await clear();
 const replies=await Promise.all([run({action:'cycle',now}),run({action:'cycle',now})]);
 assert.equal(replies.reduce((n,r)=>n+r.calls.length,0),3);
 await clear();
 await run({action:'cycle',now,rateLimit:true});
 const r=await run({action:'cycle',now:now+1800000});assert.equal(r.calls.length,0);
});

test('legacy cached observations retain original timestamps; failed refresh cannot refresh last-seen',async()=>{
 await clear();
 const originalAt=new Date(now-86400000).toISOString();
 const legacy=event('legacy',{precision:'Year',checkedAt:originalAt});
 const previous={attemptedAt:originalAt,sources:{events:{events:[legacy],checkedAt:originalAt,status:'ok',complete:true}}};
 await run({action:'cycle',now,previous,failure:'events'});
 const row=await db.prepare("SELECT last_seen,completed FROM catalog_events WHERE id='event:legacy'").first();
 assert.equal(row.last_seen,originalAt);assert.equal(row.completed,0);
 const result=await run({action:'read',params:{view:'tentative'},now});assert.equal(result.events[0].stale,true);
});

test('public history handler rejects invalid dates/cursors and returns bounded change metadata',async()=>{
 for(const params of [{view:'invalid'},{view:'archive',from:'2026-02-30'},{view:'archive',from:'9999-99-99'},
  {view:'archive',from:'2026-12-01',to:'2026-01-01'},{view:'archive',offset:'-1'},{changes:'event:bad%id'}]) {
  const r=await mf.dispatchFetch('https://test.invalid/',{method:'POST',body:JSON.stringify({action:'api',params})});
  assert.equal(r.status,400,JSON.stringify(params));
 }
 await clear();await run({action:'persist',events:[event('changes')],at});
 const result=await run({action:'api',params:{changes:'event:changes'}});assert.equal(result.changes.length,1);
 assert.equal(result.changes[0].event.videos[0].url,video.url);
});


test('history persistence and history reads survive independent KV failures',async()=>{
 await clear();
 const launches=[{id:'kv-outage',name:'Launch during KV outage',program:[{id:17}],net:'2026-12-01T12:00:00Z',net_precision:{name:'Minute'},vid_urls:[{url:video.url,publisher:'NASA'}]}];
 await run({action:'cycle',now,kvWriteFailure:true,launches});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM catalog_events').first()).n,1);
 const result=await run({action:'api',kvReadFailure:true,params:{view:'upcoming'}});
 assert.equal(result.events[0].title,'Launch during KV outage');
 assert.equal(result.lastSuccessfulAt,at);
});

test('backfill refuses foreign pagination and stops at the durable source page caps',async()=>{
 await clear();
 let result=await run({action:'cycle',now,history:{count:30,results:[],next:'https://evil.example/?offset=20'}});
 assert.equal(result.calls.length,3);
 let plan=JSON.parse((await db.prepare("SELECT value FROM catalog_control WHERE name='backfill'").first()).value);
 assert.equal(plan.error,'invalid_pagination');assert.equal(plan.feeds.launches.pages,0);
 plan.feeds={launches:{pages:20,offset:400,done:false,capped:true},events:{pages:20,offset:400,done:false,capped:true}};
 await db.prepare("UPDATE catalog_control SET value=? WHERE name='backfill'").bind(JSON.stringify(plan)).run();
 result=await run({action:'cycle',now:now+1800000});assert.equal(result.calls.length,2);
 const listing=await run({action:'read',params:{view:'archive'},now:now+1800000});assert.match(listing.note,/cap reached, coverage incomplete/);
});
