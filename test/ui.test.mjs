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
  assert.equal(st.version, '0.2.1'); assert.equal(st.paused, false);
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
  for (const word of ['Home','Settings','Paused','Resume','Pairing code','MCP URL','Access & Protection','Connected clients','Revoke All','Protect sensitive pages','Control indicator','Screenshots','Network','Save & reconnect','Activity alerts','System checks','browser:read','Recent activity','Error reports','Check update','Finish setup','Two steps once. Then your agent can use this browser.','Debug console','Copy help info','Copy setup prompt','Copy first prompt','Paste the setup prompt into Muse, Grok Bot or another agent.','Clear activity','Automatic update checks','Reset pairing','Test relay','Cloudflare Relay','Relay link','Local Companion','Local app key','Test local app','Add free relay (one tap)'])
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
  assert.equal(app.split("'Add free relay (one tap)'").length - 1, 1, 'exactly one relay button');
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

test('progressive disclosure: one primary on setup, manual paste advanced-only in Settings', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  const shell = fs.readFileSync(new URL('../ui/src/PodShell.tsx', import.meta.url), 'utf8');
  assert.ok(!app.includes('restricted:'), 'no duplicate warning banner above the one action');
  assert.ok(app.includes('canSkip: isCompanion || setupEscape'), 'skip link hidden until 1-tap fails');
  assert.ok(app.includes('setSetupEscape(true)'), 'failure reveals the escape');
  assert.ok(app.includes("advanced: !isCompanion"), 'manual relay paste is advanced in relay mode');
  assert.ok(shell.includes('props.network.advanced && !networkOpen'), 'Settings hides paste field until asked');
  assert.ok(app.includes('unreachable >= 3'), 'entry-down fails fast, no 5-minute spin');
});

test('setup is Relay + Pair only, no redundant Extension step', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(!app.includes("{ label: 'Extension'"), 'UI runs inside the extension; Extension step is functionless');
  assert.ok(!app.includes('Extension is offline'), 'offline means relay not connected, say that instead');
  const checks = app.slice(app.indexOf('checks={['), app.indexOf('settingsExtra='));
  assert.equal(checks.split('{ label:').length - 1, 2, 'exactly two setup steps');
  assert.ok(checks.includes("'Relay'") && checks.includes("'Pair a client'"));
  const assets = fs.readdirSync(new URL('../extension/assets/', import.meta.url));
  const bundle = fs.readFileSync(new URL(`../extension/assets/${assets.find(f => /^main-[\w-]+\.js$/.test(f))}`, import.meta.url), 'utf8');
  assert.ok(!bundle.includes('This card checks itself'), 'shipped bundle has no Extension step');
  assert.ok(!bundle.includes('Extension is offline'), 'shipped bundle has no fake extension-offline alert');
});

test('shipped bundle is fresh: exactly one main bundle, carries 1-tap entry, no paste UI', () => {
  const assets = fs.readdirSync(new URL('../extension/assets/', import.meta.url));
  const mains = assets.filter(f => /^main-[\w-]+\.js$/.test(f));
  assert.equal(mains.length, 1, `stale bundles shipped: ${mains.join(', ')} (run npm run build:ui and commit the fresh bundle)`);
  const popup = fs.readFileSync(new URL('../extension/popup.html', import.meta.url), 'utf8');
  assert.ok(popup.includes(`assets/${mains[0]}`), 'popup.html references the shipped bundle');
  const bundle = fs.readFileSync(new URL(`../extension/assets/${mains[0]}`, import.meta.url), 'utf8');
  assert.ok(bundle.includes('browserpod.starfall.page'), 'bundle carries the 1-tap entry, not a stale build');
  assert.equal(bundle.split('Add free relay (one tap)').length - 1, 1, 'exactly one relay button in shipped bundle');
  assert.ok(!bundle.includes('Paste the relay link'), 'no paste-the-link UI in shipped bundle');
  assert.ok(bundle.includes('Advanced: add relay link by hand'), 'manual paste behind Advanced in shipped bundle');
});

test('zero-ROI duplicates removed: Settings setup block, activity status line', () => {
  const app = fs.readFileSync(new URL('../ui/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(!app.includes('Full setup guide'), 'no duplicate setup-guide buttons in Settings');
  assert.ok(!app.includes('Setup instructions'), 'no duplicate Settings setup block');
  assert.ok(app.includes('aria-label="Local app key"'), 'companion key field kept');
  assert.ok(app.includes('Two steps once'), 'intro matches the two real steps');
  assert.ok(app.includes('useState(true); // default read+write full access'), 'Access full-access default kept');
  const assets = fs.readdirSync(new URL('../extension/assets/', import.meta.url));
  const bundle = fs.readFileSync(new URL(`../extension/assets/${assets.find(f => /^main-[\w-]+\.js$/.test(f))}`, import.meta.url), 'utf8');
  assert.ok(!bundle.includes('Full setup guide'), 'shipped bundle has no duplicate guide buttons');
  assert.ok(bundle.includes('Two steps once'), 'shipped bundle carries two-step setup');
});
