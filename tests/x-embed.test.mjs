import test from 'node:test';
import assert from 'node:assert/strict';
import { xEmbedSource } from '../assets/js/event-model.js';

let serial = 0;
const tick = () => new Promise(resolve => setImmediate(resolve));
const first = 'https://x.com/i/broadcasts/2gqOaJVRyzQolq';
const post = 'https://x.com/NASA/status/20';
const mission = { id: 'launch:1', title: 'Mission coverage', checkedAt: new Date().toISOString() };
const broadcast = (url = first) => ({ url, publisher: 'X', liveReported: false });

async function harness(t) {
 const saved = Object.fromEntries(['document', 'window', 'MutationObserver', 'setTimeout', 'clearTimeout'].map(key => [key, globalThis[key]]));
 const timers = new Map();
 class Node {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.dataset = {}; this.hidden = false; this.textContent = ''; this.isConnected = true; }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  remove() { this.removed = true; }
  focus() { document.activeElement = this; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(tag) { return this.children.flatMap(child => [...(child.tagName === tag.toUpperCase() ? [child] : []), ...child.querySelectorAll(tag)]); }
 }
 const nodes = new Map(['x-broadcast-panel', 'x-broadcast-mount', 'x-broadcast-status', 'x-broadcast-retry', 'x-broadcast-close', 'x-broadcast-source', 'x-broadcast-title', 'x-broadcast-meta', 'yt-player', 'events-search'].map(id => [id, new Node()]));
 nodes.get('x-broadcast-panel').hidden = true;
 const head = new Node('head'), opener = new Node('button');
 const observers = [];
 const catalogButtons = [];
 globalThis.document = { getElementById: id => nodes.get(id), createElement: tag => new Node(tag), querySelectorAll: () => catalogButtons,
  head, activeElement: opener, documentElement: { dataset: { theme: 'dark' } } };
 globalThis.window = {};
 globalThis.MutationObserver = class { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() { this.disconnected = true; } };
 globalThis.setTimeout = fn => { const id = Symbol(); timers.set(id, fn); return id; };
 globalThis.clearTimeout = id => timers.delete(id);
 const module = await import(`../assets/js/x-embed.js?test=${serial++}`);
 t.after(() => { module.closeXEmbed(); Object.assign(globalThis, saved); });
 const listeners = [], mounts = [], quotes = [];
 function install({ render = true, frame = true } = {}) {
  window.twttr = { events: { bind: (_name, fn) => listeners.push(fn) }, widgets: { load(mount) {
   mounts.push(mount); quotes.push(mount.children[0]);
   if (frame) { const iframe = new Node('iframe'); const id = mount.children[0].getAttribute('data-broadcast-id');
    iframe.src = id ? `https://studio.x.com/embed/broadcast/${id}` : 'https://platform.x.com/embed/Tweet.html'; mount.appendChild(iframe); }
   if (render) listeners.forEach(fn => fn({ target: mount.children.at(-1) }));
  } } };
 }
 return { ...module, nodes, head, opener, observers, timers, mounts, quotes, listeners, install,
  addCatalogButton(eventId, url) { const button = new Node('button'); button.dataset.xEventId = eventId; button.dataset.xSourceUrl = url; catalogButtons.push(button); return button; },
  async scriptReady(options) { install(options); head.children.at(-1).onload(); await tick(); },
  expire() { for (const fn of [...timers.values()]) fn(); timers.clear(); } };
}

test('only supported public X post and broadcast paths are eligible, without credentials or tracking queries', () => {
 assert.deepEqual(xEmbedSource(first + '?s=20#watch'), { kind: 'broadcast', id: '2gqOaJVRyzQolq', url: first });
 assert.deepEqual(xEmbedSource('https://twitter.com/NASA/status/12345678901234567890?s=20'), { kind: 'post', id: '12345678901234567890', url: 'https://x.com/i/web/status/12345678901234567890' });
 assert.equal(xEmbedSource('https://mobile.twitter.com/NASA/status/20').id, '20');
 for (const url of ['https://x.com/NASA', 'http://x.com/NASA/status/20', 'https://x.com.attacker.org/NASA/status/20',
  'https://user:password@x.com/NASA/status/20', 'https://x.com:8443/NASA/status/20', 'https://x.com/i/broadcasts/<script>',
  'https://x.com/i/broadcasts/abc/extra', 'https://x.com/NASA/status/123456789012345678901', 'javascript:alert(1)']) assert.equal(xEmbedSource(url), null, url);
});

test('import, catalog updates and unsupported sources make no provider requests', async t => {
 const h = await harness(t);
 h.updateXEmbed([mission]);
 assert.equal(h.openXEmbed(mission, broadcast('https://evil.example/')), false);
 assert.equal(h.head.children.length, 0);
 assert.equal(h.nodes.get('x-broadcast-panel').hidden, true);
});

test('explicit broadcast selection uses the official player iframe with DNT and no parent-page X script', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, broadcast());
 assert.equal(h.head.children.length, 0);
 const frame = h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0];
 assert.equal(frame.src, 'https://studio.x.com/embed/broadcast/2gqOaJVRyzQolq?dnt=true');
 assert.equal(frame.referrerPolicy, 'strict-origin-when-cross-origin');
 assert.equal(frame.allowFullscreen, true);
 frame.onload();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /player opened.*not been independently verified/);
 h.closeXEmbed(); frame.onload();
 assert.equal(h.nodes.get('x-broadcast-panel').hidden, true);
});

test('explicit post selection loads the official library once and constructs privacy-limited markup', async t => {
 const h = await harness(t);
 assert.equal(h.openXEmbed(mission, broadcast(post)), true);
 assert.equal(h.head.children.length, 1);
 assert.equal(h.head.children[0].src, 'https://platform.x.com/widgets.js');
 assert.equal(h.head.children[0].referrerPolicy, 'strict-origin-when-cross-origin');
 await h.scriptReady();
 assert.equal(h.quotes[0].className, 'twitter-tweet');
 assert.equal(h.quotes[0].getAttribute('data-dnt'), 'true');
 assert.equal(h.quotes[0].getAttribute('data-theme'), 'dark');
 assert.match(h.nodes.get('x-broadcast-status').textContent, /embed loaded.*not been independently verified/);
 h.openXEmbed(mission, broadcast(post)); await tick();
 assert.equal(h.mounts.length, 1);
 assert.equal(h.head.children.length, 1);
});

test('a stalled broadcast keeps the source, retry and featured player available without claiming media success', async t => {
 const h = await harness(t);
 const main = h.nodes.get('yt-player'); const original = {};
 main.appendChild(original);
 h.openXEmbed(mission, broadcast());
 const frame = h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0];
 h.expire();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /playback could not be confirmed/);
 assert.equal(h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0], frame);
 assert.equal(h.nodes.get('x-broadcast-retry').hidden, false);
 assert.equal(main.children[0], original);
});

test('a mismatched or unrelated frame cannot acknowledge the selected broadcast', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, broadcast());
 const frame = h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0];
 for (const url of ['https://studio.x.com/embed/broadcast/other', 'https://studio.x.com.attacker.org/embed/broadcast/2gqOaJVRyzQolq']) {
  frame.src = url; frame.onload();
  assert.match(h.nodes.get('x-broadcast-status').textContent, /Loading/);
 }
});

test('post embeds preserve the public source, branding and media through the official widget', async t => {
 const h = await harness(t); h.install();
 h.openXEmbed(mission, broadcast('https://x.com/NASA/status/20')); await tick();
 assert.equal(h.quotes[0].className, 'twitter-tweet');
 assert.equal(h.quotes[0].getAttribute('data-conversation'), 'none');
 assert.equal(h.quotes[0].getAttribute('data-dnt'), 'true');
 assert.equal(h.quotes[0].children[0].href, 'https://x.com/i/web/status/20');
 assert.equal(h.nodes.get('x-broadcast-source').href, 'https://x.com/i/web/status/20');
});

test('blocked scripts retain the main player and expose source and retry; retry can recover', async t => {
 const h = await harness(t);
 const main = h.nodes.get('yt-player'); const original = {};
 main.appendChild(original);
 h.openXEmbed(mission, broadcast(post));
 h.head.children[0].onerror(); await tick();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /could not load/);
 assert.equal(h.nodes.get('x-broadcast-retry').hidden, false);
 assert.equal(h.nodes.get('x-broadcast-source').href, 'https://x.com/i/web/status/20');
 assert.equal(main.children[0], original);
 h.nodes.get('x-broadcast-retry').onclick();
 assert.equal(h.head.children.length, 2);
 await h.scriptReady();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /embed loaded/);
});

test('a frame alone is not proof of a loaded widget or playing video and is preserved on timeout', async t => {
 const h = await harness(t); h.install({ render: false });
 h.openXEmbed(mission, broadcast(post)); await tick();
 h.observers.at(-1).fn();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /requested.*unverified/);
 h.expire();
 assert.match(h.nodes.get('x-broadcast-status').textContent, /could not be confirmed/);
 assert.equal(h.mounts[0].querySelectorAll('iframe').length, 1);
 assert.equal(h.nodes.get('x-broadcast-retry').hidden, false);
});

test('closing cancels pending work, restores keyboard focus, and ignores a late library callback', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, broadcast(post));
 h.nodes.get('x-broadcast-close').onclick();
 assert.equal(document.activeElement, h.opener);
 assert.equal(h.nodes.get('x-broadcast-panel').hidden, true);
 await h.scriptReady();
 assert.equal(h.mounts.length, 0);
 assert.equal(h.nodes.get('x-broadcast-mount').children.length, 0);
});

test('rapid source changes use distinct mounts and ignore old render callbacks', async t => {
 const h = await harness(t); h.install({ render: false, frame: false });
 h.openXEmbed(mission, broadcast(post)); await tick();
 const oldMount = h.mounts[0];
 h.openXEmbed(mission, broadcast('https://x.com/NASA/status/21')); await tick();
 assert.notEqual(h.mounts[1], oldMount);
 h.listeners[0]({ target: oldMount });
 assert.match(h.nodes.get('x-broadcast-status').textContent, /Loading/);
 assert.equal(h.quotes[1].children[0].href, 'https://x.com/i/web/status/21');
 assert.equal(h.nodes.get('x-broadcast-source').href, 'https://x.com/i/web/status/21');
});

test('metadata updates never reload the widget and do not promote old source status to live playback', async t => {
 const h = await harness(t); h.install();
 h.openXEmbed(mission, broadcast(post)); await tick();
 h.updateXEmbed([{ ...mission, stale: true, videos: [broadcast(post)] }]);
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /out of date/);
 assert.equal(h.mounts.length, 1);
 h.updateXEmbed([]);
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /no longer listed/);
 assert.equal(h.mounts.length, 1);
});

for (const state of ['broadcast-loaded', 'broadcast-timeout', 'post-script-error']) {
 test(`Retry replaces the ${state} session, renews its deadline and preserves the catalog focus target`, async t => {
  const h = await harness(t);
  const isPost = state === 'post-script-error';
  h.openXEmbed(mission, broadcast(isPost ? post : first));
  const root = h.nodes.get('x-broadcast-mount');
  const previousMount = root.children[0];
  const previousFrame = root.querySelectorAll('iframe')[0];
  if (state === 'broadcast-loaded') previousFrame.onload();
  else if (state === 'broadcast-timeout') h.expire();
  else { h.head.children[0].onerror(); await tick(); }
  assert.equal(h.timers.size, 0);
  const retry = h.nodes.get('x-broadcast-retry');
  retry.focus();
  retry.onclick();
  assert.notEqual(root.children[0], previousMount);
  assert.ok(h.timers.size > 0, 'retry must start a new loading deadline');
  assert.match(h.nodes.get('x-broadcast-status').textContent, /Loading/);
  if (previousFrame) {
   previousFrame.onload(); // stale callback cannot complete the new request
   assert.match(h.nodes.get('x-broadcast-status').textContent, /Loading/);
  }
  if (isPost) await h.scriptReady();
  else {
   root.querySelectorAll('iframe')[0].onload();
   // Repeated retry must retain the original opener, too.
   retry.focus(); retry.onclick();
  }
  h.nodes.get('x-broadcast-close').onclick();
  assert.equal(document.activeElement, h.opener);
  assert.equal(root.children.length, 0);
 });
}

test('Retry retains refreshed metadata instead of restoring an earlier reported-live label', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, { ...broadcast(), liveReported: true });
 h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0].onload();
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /Live reported/);
 h.updateXEmbed([{ ...mission, title: 'Updated mission title', stale: true,
  videos: [{ ...broadcast(), publisher: 'Updated broadcaster', liveReported: false }] }]);
 h.nodes.get('x-broadcast-retry').onclick();
 assert.equal(h.nodes.get('x-broadcast-title').textContent, 'Updated mission title');
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /Updated broadcaster.*out of date/);
 assert.doesNotMatch(h.nodes.get('x-broadcast-meta').textContent, /Live reported/);
});

test('Retry retains a missing-source warning until a later catalog actually lists the source again', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, { ...broadcast(), liveReported: true });
 h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0].onload();
 h.updateXEmbed([]);
 h.nodes.get('x-broadcast-retry').onclick();
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /no longer listed/);
 assert.equal(h.nodes.get('x-broadcast-source').href, first);
 h.updateXEmbed([{ ...mission, videos: [broadcast()] }]);
 h.nodes.get('x-broadcast-mount').querySelectorAll('iframe')[0].onload();
 h.nodes.get('x-broadcast-retry').onclick();
 assert.match(h.nodes.get('x-broadcast-meta').textContent, /unconfirmed/);
 assert.doesNotMatch(h.nodes.get('x-broadcast-meta').textContent, /no longer listed/);
});

test('Close focuses the current replacement opener using both event and canonical source identity', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, broadcast());
 h.opener.isConnected = false;
 h.addCatalogButton('other-mission', first);
 h.addCatalogButton(mission.id, 'https://x.com/i/broadcasts/other');
 const replacement = h.addCatalogButton(mission.id, first);
 h.nodes.get('x-broadcast-close').onclick();
 assert.equal(document.activeElement, replacement);
});

test('Close after a missing-source retry falls back to catalog search when no replacement opener exists', async t => {
 const h = await harness(t);
 h.openXEmbed(mission, broadcast());
 h.opener.isConnected = false;
 h.addCatalogButton('other-mission', first);
 h.updateXEmbed([]);
 h.expire();
 h.nodes.get('x-broadcast-retry').focus();
 h.nodes.get('x-broadcast-retry').onclick();
 h.nodes.get('x-broadcast-close').onclick();
 assert.equal(document.activeElement, h.nodes.get('events-search'));
});
