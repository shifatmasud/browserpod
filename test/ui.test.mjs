import test from 'node:test'; import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

test('relay status: owner-only, clients/scopes/activity, no typed text or secrets', async () => {
  const { RelayCore } = await import('../relay/relay-core.mjs');
  const mem = new Map();
  const core = new RelayCore({ get: async k => mem.get(k), put: async (k, v) => mem.set(k, v) });
  await assert.rejects(() => core.status('nope'));
  await core.registerDevice('dev-secret');
  const { code } = await core.newPairingCode('dev-secret', ['browser:read', 'browser:control']);
  assert.match(code, /^\d{6}$/);
  const pair = await core.pair(code, 'agent-a', ['browser:read', 'browser:control']);
  const st = await core.status('dev-secret');
  assert.equal(st.version, '0.2.0'); assert.equal(st.paused, false);
  assert.equal(st.clients.length, 1); assert.deepEqual(st.clients[0].scopes, ['browser:read', 'browser:control']);
  assert.ok(st.clients[0].id); assert.equal(st.sentry.configured, false);
  assert.ok(!JSON.stringify(st).includes(pair.token) && !JSON.stringify(st).includes('tokenHash'));
  const rv = await core.revoke('dev-secret', st.clients[0].id);
  assert.equal(rv.clients, 0);
  const cl = await core.clearActivity('dev-secret');
  assert.equal(cl.activity, 0);
});

test('extension ships React popup + options built from Shade-DS ui source', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url)));
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.options_page, 'options.html');
  for (const f of ['../extension/popup.html', '../extension/options.html', '../ui/src/App.tsx',
    '../ui/src/theme.ts', '../ui/src/components/core/Button.tsx', '../ui/src/components/core/Toggle.tsx',
    '../ui/src/components/core/SegmentedTab.tsx', '../ui/src/components/core/Input.tsx'])
    assert.ok(fs.existsSync(new URL(f, import.meta.url)), f);
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8') + fs.readFileSync(new URL('../ui/src/PodShell.tsx', import.meta.url), 'utf8');
  for (const word of ['Home','Settings','Paused','Resume','Pairing code','MCP URL','Access & Protection','Connected clients','Revoke All','Protect sensitive pages','Control indicator','Screenshots','Network','Save & reconnect','Activity alerts','System checks','browser:read','Recent activity','Error reports','Check update','Finish setup','Do these steps once. Then your agent can use this browser.','Debug console','Copy help info','Copy setup prompt','Copy first prompt','Paste the setup prompt into Muse, Grok Bot or another agent.','Clear activity','Automatic update checks','Reset pairing','Test relay','Cloudflare Relay','Relay link','Local Companion','Local app key','Test local app','Setup instructions','Add free relay (one tap)'])
    assert.ok(app.includes(word), word);
  assert.ok(!/border:\s*['"`]?\d/.test(app), 'no plain CSS borders in App');
  assert.ok(!app.includes('<footer') && !app.includes('fork proposal'), 'no bottom text');
  assert.ok(app.includes("flexWrap: 'nowrap'"), 'Live one row');
});

test('webhook filter is honestly tools, MCP copy never copies placeholder, checks await fresh state', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  const shell = fs.readFileSync(new URL('../ui/src/PodShell.tsx', import.meta.url), 'utf8');
  // Backend filters cmd.tool, so BrowserPod adapter copy must say tools, not sites.
  assert.ok(app.includes("appsLabel: 'Tool filter (optional)'"));
  assert.ok(app.includes("appsPlaceholder: 'browser_click, browser_type'"));
  assert.ok(app.includes("appsHint: 'Leave blank to send alerts for every tool.'"));
  assert.ok(shell.includes('props.webhook.appsLabel'));
  // Placeholder text is display-only: copy/share/setup-prompt guarded by a real URL.
  assert.ok(app.includes('const hasMcpUrl'));
  assert.ok(app.includes('needRelayFirst'));
  assert.ok(!app.includes("onCopyUrl={() => copy('url', mcpUrl)}"));
  // Check/Test notices come from the awaited refresh result, never stale online.
  assert.ok(app.includes('const { online: freshOnline } = await refresh()'));
  assert.ok(!app.includes("refresh(); setNotice(online"));
  assert.ok(!app.includes("'Check capture'"), 'no fake capture check');
});

test('relay setup lives on homepage setup card, one tap, not Settings only', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes('const relaySetup ='), 'home setup relay block');
  assert.ok(app.includes('extra: isCompanion ? undefined : relaySetup'), 'relay check step carries setup');
  assert.ok(app.includes("actionLabel: isCompanion ? 'Check again' : 'Add free relay (one tap)'"), 'restricted box one-tap, not Check again to Settings');
  assert.ok(!app.includes('Open Settings, then Network. Tap Add free relay'), 'no Settings-only relay instruction');
  assert.ok(app.includes('const saveNetwork ='), 'one save handler reused Home + Settings');
});

test('first relay code uses full-access pairing scopes, never hardcoded read-only', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(!app.includes("/pair/code', { scopes: ['browser:read'] }"), 'auto-mint must not hardcode read-only');
  assert.ok(app.includes("/pair/code', { scopes: pairingScopes }"));
});

test('relay setup is 1 tap OAuth, zero copy-paste on Home', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes("const ENTRY = 'https://browserpod.starfall.page'"));
  assert.ok(app.includes('/start?nonce=') && app.includes('/result?nonce='));
  assert.ok(app.includes('const addFreeRelay ='));
  const home = app.slice(app.indexOf('const relaySetup'), app.indexOf('return <PodShell'));
  assert.ok(!home.includes('<Input'), 'no paste field on Home setup card');
  assert.ok(!app.includes('deploy.workers.cloudflare.com'), 'deploy button cannot return URL, removed');
  assert.ok(!app.includes('paste its link'), 'no paste instruction');
  assert.ok(fs.existsSync(new URL('../entry/worker.mjs', import.meta.url)));
});
