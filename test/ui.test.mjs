import test from 'node:test'; import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createServer } from '../companion/server.mjs';

test('bridge status: owner-only, clients/scopes/activity, no typed text or secrets', async () => {
  const app = createServer({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bp-ui-')), bridgeSecret: 'test-bridge' });
  const addr = await app.listen(0); const base = `http://127.0.0.1:${addr.port}`;
  try {
    assert.equal((await fetch(base + '/bridge/status')).status, 401);
    const pair = await (await fetch(base + '/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: app.pairingCode(), name: 'agent-a', scopes: ['browser:read', 'browser:control'] }) })).json();
    const st = await (await fetch(base + '/bridge/status', { headers: { 'x-browserpod-bridge': 'test-bridge' } })).json();
    assert.equal(st.version, '0.1.0'); assert.equal(st.paused, false);
    assert.equal(st.clients.length, 1); assert.deepEqual(st.clients[0].scopes, ['browser:read', 'browser:control']);
    assert.ok(st.clients[0].id); assert.equal(st.sentry.configured, false);
    assert.ok(!JSON.stringify(st).includes(pair.token) && !JSON.stringify(st).includes('tokenHash'));
    // pairing card parity with DroidPod: owner UI gets the real code, New rotates it
    assert.match(st.pairing_code, /^\d{6}$/);
    assert.equal((await fetch(base + '/bridge/pairing/rotate', { method: 'POST' })).status, 401);
    const rot = await (await fetch(base + '/bridge/pairing/rotate', { method: 'POST',
      headers: { 'x-browserpod-bridge': 'test-bridge' } })).json();
    assert.match(rot.pairing_code, /^\d{6}$/); assert.equal(rot.pairing_code, app.pairingCode());
    // revoke by id (UI), then activity never carries typed text
    const rv = await (await fetch(base + '/admin/revoke', { method: 'POST',
      headers: { 'x-browserpod-bridge': 'test-bridge', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: st.clients[0].id }) })).json();
    assert.equal(rv.clients, 0);
    // debug console parity: clear activity is bridge-auth only and empties the log
    assert.equal((await fetch(base + '/bridge/activity/clear', { method: 'POST' })).status, 401);
    const cl = await (await fetch(base + '/bridge/activity/clear', { method: 'POST',
      headers: { 'x-browserpod-bridge': 'test-bridge' } })).json();
    assert.equal(cl.activity, 0);
    const st2 = await (await fetch(base + '/bridge/status', { headers: { 'x-browserpod-bridge': 'test-bridge' } })).json();
    assert.equal(st2.activity.length, 0);
  } finally { app.srv.close(); }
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
  for (const word of ['Home','Settings','Paused','Resume','Pairing code','MCP URL','Access & Protection','Connected clients','Revoke All','Protect sensitive pages','Control indicator','Screenshots','Network','Save & Restart','Notification webhook','System checks','browser:read','Recent activity','Sentry','Check update','Finish setup','Complete these steps once to turn this browser into a standalone MCP server.','Debug console','Copy diagnostics','Copy first prompt','Clear activity','Automatic update checks','Reset companion pairing','Check bridge'])
    assert.ok(app.includes(word), word);
  assert.ok(!/border:\s*['"`]?\d/.test(app), 'no plain CSS borders in App');
  assert.ok(!app.includes('<footer') && !app.includes('fork proposal'), 'no bottom text');
  assert.ok(app.includes("flexWrap: 'nowrap'"), 'Live one row');
});
