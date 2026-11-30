import test from 'node:test';
import assert from 'node:assert/strict';

test('a delayed station lookup cannot replace a chosen broadcast; switching keeps a stable player host', async () => {
 const original = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch, setInterval: globalThis.setInterval };
 class Node extends EventTarget {
  children = []; classList = { toggle() {} }; textContent = ''; innerHTML = '';
  replaceChildren(...children) { this.children = children; }
  appendChild(child) { this.children.push(child); }
  querySelector() { return new Node(); }
 }
 const nodes = new Map(['stream-status', 'video-overlay', 'stream-title', 'stream-source', 'stream-checked', 'stream-note', 'stream-official', 'yt-player', 'refresh-stream', 'show-featured', 'show-station'].map(id => [id, new Node()]));
 const host = nodes.get('yt-player'); const players = []; const loaded = []; const requests = [];
 const win = new EventTarget();
 win.location = { origin: 'https://iss.example' };
 win.YT = { PlayerState: { ENDED: 0, PLAYING: 1 }, Player: class {
  constructor(target, options) { this.target = target; this.options = options; players.push(this); loaded.push(options.videoId); }
  loadVideoById(id) { loaded.push(id); }
  destroy() { host.replaceChildren(); }
 } };
 globalThis.window = win;
 globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Node() };
 globalThis.setInterval = () => 0;
 globalThis.fetch = url => new Promise(resolve => requests.push({ url, resolve }));
 try {
  const { initStream, selectBroadcast } = await import('../assets/js/stream.js');
  const start = initStream();
  const event = { id: 'launch:1', title: 'Selected mission', videos: [], checkedAt: new Date().toISOString() };
  const video = { videoId: 'YLrybIli73I', url: 'https://youtu.be/YLrybIli73I', publisher: 'NASA', languageName: 'English', coverage: 'official' };
  event.videos = [video];
  selectBroadcast(event, video);
  requests[0].resolve(Response.json({ title: 'Delayed station response', videoId: 'station0001', status: 'live' }));
  await start;
  assert.equal(nodes.get('stream-title').textContent, 'Selected mission');
  assert.deepEqual(loaded, ['YLrybIli73I']);
  nodes.get('refresh-stream').dispatchEvent(new Event('click'));
  assert.equal(requests.length, 1); // selection survives ordinary metadata refresh
  nodes.get('show-station').dispatchEvent(new Event('click'));
  assert.equal(requests[1].url, '/api/stream?view=station');
  requests[1].resolve(Response.json({ title: 'Station', videoId: 'station0001', status: 'live' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get('stream-title').textContent, 'Station');
  assert.deepEqual(loaded, ['YLrybIli73I', 'station0001']);
  players[0].options.events.onError();
  selectBroadcast(event, video);
  assert.equal(nodes.get('yt-player'), host);
  assert.equal(host.children.length, 1);
  assert.equal(players.length, 3); // failed camera automatically returned to catalog coverage
 } finally { Object.assign(globalThis, original); }
});
