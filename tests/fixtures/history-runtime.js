import { persistEvents, readHistory, lifecycle } from '../../functions/_shared/event-history.js';
import { refreshIssEvents, onRequestGet } from '../../functions/api/events.js';
export default {
 async fetch(request,env) {
  const input=await request.json();
  if(input.action==='api') return onRequestGet({env:{...env,STREAM_STATE:{get:async()=>{if(input.kvReadFailure)throw new Error('KV unavailable');return input.snapshot || null;}}},request:new Request('https://test.invalid/api/events?'+new URLSearchParams(input.params))});
  if(input.action==='persist') { await persistEvents(env.EVENT_HISTORY,input.events,input.at); return Response.json({ok:true}); }
  if(input.action==='read') return Response.json(await readHistory(env.EVENT_HISTORY,new URLSearchParams(input.params),input.snapshot || {},input.now));
  if(input.action==='cycle') {
   const values=new Map(input.previous?[['iss-event-catalog-v1',input.previous]]:[]),calls=[];
   const snapshot=await refreshIssEvents({...env,STREAM_STATE:{get:async key=>values.get(key),put:async(key,value)=>{if(input.kvWriteFailure)throw new Error('KV unavailable');values.set(key,JSON.parse(value));}}},async(url,options)=>{
    new Request(url,options);calls.push(url);
    const source=url.includes('/launches/')?'launches':'events';
    if(input.failure===source) throw new Error('network');
    if(input.rateLimit && url.includes('/previous/')) return new Response(null,{status:429,headers:{'retry-after':'7200'}});
    if(url.includes('/previous/')) return Response.json(input.history || {results:[],count:0,next:null});
    const results=input[source] || [];
    return Response.json({results,count:input.incomplete?100:results.length,next:input.incomplete?url+'&offset='+calls.length*20:null});
   },input.now);
   return Response.json({snapshot,calls});
  }
  return Response.json(lifecycle(input.event,input.now));
 }
};
