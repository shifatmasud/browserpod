import test from 'node:test'; import assert from 'node:assert';
import { handle, signState, verifyState, validNonce, provisionRelay } from '../entry/worker.mjs';

const env = { CLOUDFLARE_OAUTH_CLIENT_ID: 'cid', ENTRY_SECRET: 'test-secret' };
const memStore = () => { const m = new Map(); return {
  put: async (k, v, exp) => m.set(k, { v, exp }),
  take: async k => { const h = m.get(k); m.delete(k); return h && h.exp > Date.now() ? h.v : null; } }; };
const nonce = 'a'.repeat(64);

test('state sign/verify: tamper and expiry rejected', async () => {
  const s = await signState('k', { nonce, verifier: 'v', exp: Date.now() + 1000 });
  assert.equal((await verifyState('k', s)).nonce, nonce);
  assert.equal(await verifyState('k', s + 'x'), null);
  assert.equal(await verifyState('other', s), null);
  const old = await signState('k', { nonce, verifier: 'v', exp: Date.now() - 1 });
  assert.equal(await verifyState('k', old), null);
  assert.ok(validNonce(nonce) && !validNonce('short') && !validNonce('z'.repeat(64)));
});

test('start redirects to Cloudflare OAuth PKCE, bad nonce and unconfigured honest', async () => {
  const r = await handle(new Request(`https://browserpod.starfall.page/start?nonce=${nonce}`), env, { store: memStore() });
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://dash.cloudflare.com/oauth2/auth');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(loc.searchParams.get('redirect_uri'), 'https://browserpod.starfall.page/callback');
  assert.match(loc.searchParams.get('scope'), /workers-scripts\.admin/);
  assert.equal((await handle(new Request('https://x/start?nonce=no'), env, { store: memStore() })).status, 400);
  assert.equal((await handle(new Request(`https://x/start?nonce=${nonce}`), {}, { store: memStore() })).status, 503);
});

test('callback provisions on user account, result is one-time', async () => {
  const store = memStore();
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push(String(url));
    const ok = o => Response.json(o);
    if (String(url).includes('/oauth2/token')) return ok({ access_token: 'tok' });
    if (String(url).endsWith('/accounts?per_page=50')) return ok({ success: true, result: [{ id: 'acct1' }] });
    if (String(url).includes('/settings')) return Response.json({ success: false }, { status: 404 });
    if (String(url).includes('raw.githubusercontent')) return new Response('export class BrowserPodRoom {} // ../shared/sentry.mjs');
    if (String(url).includes('/workers/scripts/browserpod-relay/subdomain')) return ok({ success: true, result: {} });
    if (String(url).includes('/workers/scripts/browserpod-relay')) return ok({ success: true, result: {} });
    if (String(url).includes('/workers/subdomain')) return ok({ success: true, result: { subdomain: 'me' } });
    if (String(url).includes('/health')) return ok({ ok: true });
    throw new Error('unexpected ' + url);
  };
  const state = await signState(env.ENTRY_SECRET, { nonce, verifier: 'v', exp: Date.now() + 60000 });
  const cb = await handle(new Request(`https://browserpod.starfall.page/callback?code=c&state=${encodeURIComponent(state)}`), env, { fetchFn, store });
  assert.equal(cb.status, 200);
  assert.match(await cb.text(), /Nothing to copy/);
  const r1 = await handle(new Request(`https://x/result?nonce=${nonce}`), env, { store });
  assert.equal((await r1.json()).relayUrl, 'https://browserpod-relay.me.workers.dev');
  const r2 = await handle(new Request(`https://x/result?nonce=${nonce}`), env, { store });
  assert.equal(r2.status, 202); // one-time: second poll pending, never replayed
});

test('provision update path skips migration', async () => {
  let metadata = '';
  const fetchFn = async (url, init = {}) => {
    if (String(url).includes('/settings')) return Response.json({ success: true, result: {} });
    if (String(url).includes('raw.githubusercontent')) return new Response('export class BrowserPodRoom {}');
    if (String(url).endsWith('/workers/scripts/browserpod-relay')) { metadata = await init.body.get('metadata').text(); return Response.json({ success: true, result: {} }); }
    if (String(url).includes('/workers/subdomain')) return Response.json({ success: true, result: { subdomain: 'me' } });
    if (String(url).includes('/health')) return Response.json({ ok: true });
    return Response.json({ success: true, result: {} });
  };
  const out = await provisionRelay({ fetchFn, token: 't', accountId: 'a' });
  assert.equal(out.updated, true);
  assert.ok(!metadata.includes('migrations'));
});

test('root serves landing HTML, health stays JSON', async () => {
  const fetchFn = async () => new Response('<title>BrowserPod</title><img src="assets/icon-stylized-dark.svg">');
  const root = await handle(new Request('https://browserpod.starfall.page/'), env, { fetchFn, store: memStore() });
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /text\/html/);
  assert.match(await root.text(), /shifatmasud\.github\.io\/browserpod\/assets\//);
  const health = await handle(new Request('https://browserpod.starfall.page/health'), env, { fetchFn, store: memStore() });
  assert.equal((await health.json()).configured, true);
});
