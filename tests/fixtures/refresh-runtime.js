import { refreshIssEvents, publicSnapshot } from '../../functions/api/events.js';

export default {
 async fetch(request) {
  const redirect = new URL(request.url).searchParams.has('redirect');
  const calls = [];
  const values = new Map();
  const env = { STREAM_STATE: {
   get: async key => values.get(key),
   put: async (key, value) => values.set(key, JSON.parse(value))
  } };
  const snapshot = await refreshIssEvents(env, async (url, options) => {
   // Construct inside workerd, where Fetch's supported options differ from Node.
   const upstream = new Request(url, options);
   calls.push({ url: upstream.url, redirect: upstream.redirect });
   if (redirect) return new Response(null, { status: 302, headers: { location: 'https://example.invalid/' } });
   if (new URL(url).hostname === 'plus.nasa.gov') return new Response('<video id="main-video" data-video-type="video/youtube" data-video-url="https://youtu.be/p60kliiJUTs"></video>', { headers: { 'content-type': 'text/html' } });
   const results = url.includes('/launches/') ? [{ id: 'runtime-launch', name: 'Runtime test', program: [{ id: 17 }], vid_urls: [{ url: 'https://plus.nasa.gov/video/runtime-launch/' }] }] : [];
   return Response.json({ count: results.length, next: null, results });
  }, Date.parse('2026-11-30T20:00:00Z'));
  return Response.json({ snapshot, public: publicSnapshot(snapshot, Date.parse('2026-11-30T20:00:00Z')), calls });
 }
};
