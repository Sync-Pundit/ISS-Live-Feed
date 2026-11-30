// One previous-feed page per cycle, only from spare slots in the shared LL2 budget.
export const BACKFILL_MAX_PAGES = 20;
export function backfillPlan(previous, now) {
 const asOf = previous?.asOf || new Date(now).toISOString();
 const from = previous?.from || new Date(now - 365 * 86400000).toISOString();
 return previous || {asOf,from,turn:0,feeds:{launches:{offset:0,pages:0,done:false},events:{offset:0,pages:0,done:false}}};
}
export function backfillUrl(plan,source) {
 const launch=source==='launches';
 const url=new URL(`https://ll.thespacedevs.com/2.3.0/${source}/previous/`);
 for(const [key,value] of Object.entries({[launch?'program':'spacestation__ids']:launch?'17':'4',
  mode:launch?'detailed':'normal',limit:'20',ordering:launch?'-net':'-date',
  [launch?'net__gte':'date__gte']:plan.from,[launch?'net__lte':'date__lte']:plan.asOf,
  offset:String(plan.feeds[source].offset)})) url.searchParams.set(key,value);
 return url.href;
}
export function advanceBackfill(plan,source,body,normalize,checkedAt) {
 const initial=new URL(backfillUrl(plan,source));
 let nextOffset=null;
 if(body.next) {
  const next=new URL(body.next);
  if(next.origin!==initial.origin || next.pathname!==initial.pathname || next.username || next.password) throw new Error('invalid_pagination');
  for(const [key,value] of initial.searchParams) if(key!=='offset' && next.searchParams.get(key)!==value) throw new Error('invalid_pagination');
  nextOffset=Number(next.searchParams.get('offset'));
  if(!Number.isInteger(nextOffset)||nextOffset<=plan.feeds[source].offset||nextOffset>10000) throw new Error('invalid_pagination');
 }
 const events=body.results.slice(0,20).map(item=>normalize(item,source,checkedAt)).filter(Boolean);
 const feed=plan.feeds[source], pages=feed.pages+1;
 const done=nextOffset===null;
 return {events,plan:{...plan,turn:plan.turn+1,lastCheckedAt:checkedAt,error:null,feeds:{...plan.feeds,
  [source]:{offset:nextOffset ?? feed.offset,pages,done,capped:!done&&pages>=BACKFILL_MAX_PAGES,total:body.count}}}};
}
