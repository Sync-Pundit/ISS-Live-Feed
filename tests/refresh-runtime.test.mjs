import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Keep the local dev registry isolated; no production bindings or credentials.
const temporary = await mkdtemp(path.join(tmpdir(), 'iss-workerd-'));
process.env.XDG_CONFIG_HOME = temporary;
const bundle = await build({ entryPoints: ['tests/fixtures/refresh-runtime.js'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
const mf = new Miniflare({ workers: [{ config: { name: 'iss-refresh-test', compatibilityDate: '2026-06-20',
 manifest: { mainModule: 'main.js', modules: { 'main.js': { type: 'esm', contents: bundle.outputFiles[0].text } } } } }] });
test.after(async () => { await mf.dispose(); await rm(temporary, { recursive: true, force: true }); });

test('actual Workers runtime refreshes LL2 and the NASA+ main player with supported Fetch options', async () => {
 const result = await (await mf.dispatchFetch('https://test.invalid/')).json();
 assert.equal(result.snapshot.sources.launches.status, 'ok');
 assert.equal(result.snapshot.sources.events.status, 'ok');
 assert.equal(result.public.status, 'ok');
 assert.equal(result.public.events[0].videos[0].videoId, 'p60kliiJUTs');
 assert.equal(result.calls.length, 3);
 assert.ok(result.calls.every(call => call.redirect === 'manual'));
});

test('actual Workers runtime rejects redirect responses without fetching their targets', async () => {
 const result = await (await mf.dispatchFetch('https://test.invalid/?redirect')).json();
 assert.equal(result.snapshot.sources.launches.error, 'upstream_http_302');
 assert.equal(result.snapshot.sources.events.error, 'upstream_http_302');
 assert.equal(result.calls.length, 2);
 assert.ok(result.calls.every(call => new URL(call.url).hostname === 'll.thespacedevs.com'));
});
