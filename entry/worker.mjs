// BrowserPod entry worker: 1-tap relay setup, zero copy-paste.
// Extension opens /start?nonce=<secret> -> Cloudflare OAuth (PKCE,
// public client) -> /callback provisions the relay into the USER's own
// Cloudflare account (their quota, token discarded, never stored) ->
// relay URL stored one-time under sha256(nonce) -> extension polls
// /result?nonce= once and auto-saves. No paste, no page switch back.
const API = 'https://api.cloudflare.com/client/v4';
export const SCOPES = 'account-settings.read workers-scripts.admin';
const SOURCE = 'https://raw.githubusercontent.com/shifatmasud/browserpod/main';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,OPTIONS' };
const json = (o, s = 200) => Response.json(o, { status: s, headers: { ...CORS, 'Cache-Control': 'no-store' } });
const page = (title, body, s = 200) => new Response(
  `<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>${title}</title><body style='font-family:system-ui;padding:2rem;line-height:1.5'><h1>${title}</h1><p>${body}</p></body>`,
  { status: s, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
const b64url = b => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const unb64 = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
export const validNonce = n => /^[a-f0-9]{32,128}$/.test(n || '');
export async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))));
}
export async function signState(secret, payload) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${await hmac(secret, body)}`;
}
export async function verifyState(secret, state, now = Date.now()) {
  const [body, sig] = String(state || '').split('.');
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  try { const p = JSON.parse(new TextDecoder().decode(unb64(body))); return p.exp > now && validNonce(p.nonce) ? p : null; }
  catch { return null; }
}
async function cf(fetchFn, token, path, init = {}) {
  const r = await fetchFn(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || b.success === false) throw new Error(`cloudflare_${r.status}:${b.errors?.[0]?.message || 'unknown'}`);
  return b.result;
}
// Provision (or update) browserpod-relay on the user's account.
// Idempotent: existing script keeps its DO data (no new migration).
export async function provisionRelay({ fetchFn = fetch, token, accountId, sourceBase = SOURCE }) {
  const acct = `/accounts/${accountId}`;
  const existing = await cf(fetchFn, token, `${acct}/workers/scripts/browserpod-relay/settings`).catch(() => null);
  const files = {};
  for (const [name, path] of [['worker.mjs', 'relay/worker.mjs'], ['relay-core.mjs', 'relay/relay-core.mjs'], ['sentry.mjs', 'shared/sentry.mjs']]) {
    const r = await fetchFn(`${sourceBase}/${path}`);
    if (!r.ok) throw new Error(`relay_source_${r.status}`);
    files[name] = (await r.text()).replaceAll('../shared/sentry.mjs', './sentry.mjs');
  }
  if (!files['worker.mjs'].includes('BrowserPodRoom')) throw new Error('relay_source_invalid');
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({
    main_module: 'worker.mjs', compatibility_date: '2026-12-24',
    bindings: [{ type: 'durable_object_namespace', name: 'ROOMS', class_name: 'BrowserPodRoom' }],
    ...(existing ? {} : { migrations: { new_tag: 'v1', new_sqlite_classes: ['BrowserPodRoom'] } }),
    observability: { enabled: true },
  })], { type: 'application/json' }));
  for (const [name, text] of Object.entries(files))
    form.append(name, new Blob([text], { type: 'application/javascript+module' }), name);
  await cf(fetchFn, token, `${acct}/workers/scripts/browserpod-relay`, { method: 'PUT', body: form });
  let sub = await cf(fetchFn, token, `${acct}/workers/subdomain`).catch(() => null);
  if (!sub?.subdomain) {
    for (const cand of ['browserpod', `browserpod-${accountId.slice(0, 6)}`]) {
      sub = await cf(fetchFn, token, `${acct}/workers/subdomain`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subdomain: cand }),
      }).catch(() => null);
      if (sub?.subdomain) break;
    }
    if (!sub?.subdomain) throw new Error('subdomain_failed');
  }
  await cf(fetchFn, token, `${acct}/workers/scripts/browserpod-relay/subdomain`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
  }).catch(() => undefined);
  const relayUrl = `https://browserpod-relay.${sub.subdomain}.workers.dev`;
  for (let i = 0; i < 5; i++) { // best-effort readiness, never fake success
    try { const h = await fetchFn(`${relayUrl}/health`); if (h.ok) return { relayUrl, updated: !!existing }; } catch {}
    await new Promise(r => setTimeout(r, 1500));
  }
  return { relayUrl, updated: !!existing, healthPending: true };
}
// store: {put(key,value,exp), take(key)} one-time result box.
export async function handle(req, env, { fetchFn = fetch, store } = {}) {
  const u = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (u.pathname === '/health')
    return json({ name: 'browserpod-entry', ok: true, configured: !!(env.CLOUDFLARE_OAUTH_CLIENT_ID && env.ENTRY_SECRET) });
  if (u.pathname === '/') { // landing at custom domain, health stays JSON
    try {
      const r = await fetchFn(`${SOURCE}/docs/index.html`);
      if (r.ok) {
        const html = (await r.text()).replaceAll('"assets/', '"https://shifatmasud.github.io/browserpod/assets/');
        return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
      }
    } catch {}
    return new Response(null, { status: 302, headers: { Location: 'https://shifatmasud.github.io/browserpod/', 'Cache-Control': 'no-store' } });
  }
  if (u.pathname === '/start') {
    const nonce = u.searchParams.get('nonce') || '';
    if (!validNonce(nonce)) return page('BrowserPod relay', 'This setup link is invalid. Go back to BrowserPod and tap Add free relay again.', 400);
    if (!env.CLOUDFLARE_OAUTH_CLIENT_ID || !env.ENTRY_SECRET)
      return page('BrowserPod relay', 'One-tap relay is not switched on yet. Nothing was connected. You can still add a relay link by hand in BrowserPod Settings.', 503);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const state = await signState(env.ENTRY_SECRET, { nonce, verifier, exp: Date.now() + 600_000 });
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const auth = new URL('https://dash.cloudflare.com/oauth2/auth');
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', env.CLOUDFLARE_OAUTH_CLIENT_ID);
    auth.searchParams.set('redirect_uri', `${u.origin}/callback`);
    auth.searchParams.set('scope', SCOPES);
    auth.searchParams.set('state', state);
    auth.searchParams.set('code_challenge', challenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    return new Response(null, { status: 302, headers: { Location: auth.toString(), 'Cache-Control': 'no-store' } });
  }
  if (u.pathname === '/callback') {
    const p = await verifyState(env.ENTRY_SECRET || '', u.searchParams.get('state'));
    const code = u.searchParams.get('code') || '';
    if (!p || !code) return page('BrowserPod relay', 'This setup link expired. Go back to BrowserPod and tap Add free relay again.', 400);
    try {
      const tr = await fetchFn('https://dash.cloudflare.com/oauth2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${u.origin}/callback`, client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID || '', code_verifier: p.verifier }),
      });
      const tok = await tr.json().catch(() => ({}));
      if (!tr.ok || !tok.access_token) throw new Error('oauth_token_failed');
      const accounts = await cf(fetchFn, tok.access_token, '/accounts?per_page=50');
      if (!accounts?.[0]?.id) throw new Error('no_account');
      const out = await provisionRelay({ fetchFn, token: tok.access_token, accountId: accounts[0].id, sourceBase: env.RELAY_SOURCE_BASE || SOURCE });
      await store.put(await sha256hex(p.nonce), out, Date.now() + 600_000);
      return page('Your relay is ready', 'Go back to BrowserPod — it connects itself. Nothing to copy.');
    } catch (e) {
      return page('Relay setup did not finish', `Nothing was connected yet (${String(e.message || e).replace(/[^a-z0-9_:-]/gi, '').slice(0, 80)}). Go back to BrowserPod and tap Add free relay again.`, 502);
    }
  }
  if (u.pathname === '/result') {
    const nonce = u.searchParams.get('nonce') || '';
    if (!validNonce(nonce)) return json({ error: 'bad_nonce' }, 400);
    const out = await store.take(await sha256hex(nonce));
    return out ? json({ ok: true, relayUrl: out.relayUrl, updated: !!out.updated }) : json({ ok: false, pending: true }, 202);
  }
  return json({ error: 'not found' }, 404);
}
export class EntryResults {
  constructor(state) { this.state = state; }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/put') { const { key, value, exp } = await req.json(); await this.state.storage.put(key, { value, exp }); return json({ ok: true }); }
    const key = u.searchParams.get('key') || '';
    const hit = await this.state.storage.get(key);
    if (hit) await this.state.storage.delete(key); // one-time
    return json(hit && hit.exp > Date.now() ? hit.value : null);
  }
}
export default {
  fetch(req, env) {
    const stub = env.RESULTS.get(env.RESULTS.idFromName('results'));
    const store = {
      put: (key, value, exp) => stub.fetch('https://entry/put', { method: 'POST', body: JSON.stringify({ key, value, exp }) }),
      take: async key => { const r = await stub.fetch(`https://entry/take?key=${key}`); return r.json(); },
    };
    return handle(req, env, { store });
  },
};
