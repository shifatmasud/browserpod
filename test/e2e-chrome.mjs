#!/usr/bin/env node
// BrowserPod real-Chrome e2e proof.
// Loads the unpacked MV3 extension into a real Chromium/Chrome (headless=new,
// or headful under xvfb with BP_HEADFUL=1), runs the relay core locally
// (test/relay-harness.mjs, same RelayCore as the Cloudflare Worker), pairs
// an agent over MCP JSON-RPC, and exercises the tools end to end.
//
// Usage: CHROME_BIN=/path/to/chrome node test/e2e-chrome.mjs [--evidence docs/proof]
// Note: chrome-headless-shell cannot load extensions; use full Chrome/Chromium.
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os';
import path from 'node:path'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRelayHarness } from './relay-harness.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = process.env.BP_EXT ? path.resolve(process.env.BP_EXT) : path.join(root, 'extension');
const evidenceName = process.env.BP_EVIDENCE_NAME || 'e2e-chrome';
const chromeBin = process.env.CHROME_BIN;
if (!chromeBin) { console.error('Set CHROME_BIN to a full Chrome/Chromium binary'); process.exit(2); }
const evidenceDir = process.argv.includes('--evidence')
  ? path.resolve(process.argv[process.argv.indexOf('--evidence') + 1]) : null;
const results = []; const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + String(detail).slice(0, 160) : ''}`);
  if (!ok) process.exitCode = 1;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const runId = Math.random().toString(36).slice(2, 10);

// --- local test page -------------------------------------------------------
const pageSrv = http.createServer((req, res) => {
  if (req.url === '/api/ping') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"pong":true}'); }
  res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'e2e-cookie=crumb; Path=/; SameSite=Lax' });
  res.end(`<!doctype html><title>BrowserPod E2E</title><h1 id=h>Hello BrowserPod</h1>
    <input id=name placeholder="your name" aria-label="name input">
    <button id=go>Go button</button><p id=out>idle</p>
    <a id=dl href="/api/ping" download="e2e-${runId}.json">dl</a>
    <div style="height:2000px"></div><p id=bottom>bottom-marker</p>
    <script>console.log('e2e-page-loaded');
    document.addEventListener('keydown',e=>console.log('keycode:'+e.code));
    document.getElementById('go').onclick=async()=>{console.log('go-clicked');
      const r=await fetch('/api/ping');const j=await r.json();
      document.getElementById('out').textContent='clicked:'+j.pong;};
    document.getElementById('name').addEventListener('keydown',e=>{
      if(e.key==='Enter')document.getElementById('out').textContent='entered';});
    </script>`);
});
await new Promise(r => pageSrv.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${pageSrv.address().port}/`;

// --- relay (default path; local harness, same core as Worker) --------------
const deviceSecret = 'e2e-device-secret-' + Math.random().toString(36).slice(2);
const room = 'e2e-room-' + runId;
const app = createRelayHarness({ timeoutMs: 20000 });
await app.core.registerDevice(deviceSecret);
const addr = await app.listen(0, '127.0.0.1');
const base = `http://127.0.0.1:${addr.port}`;
const mcpBase = base + '?room=' + room;
console.log('relay', base, 'page', pageUrl);
const newCode = async (scopes) => (await app.core.newPairingCode(deviceSecret, scopes)).code; // owner approves scopes on the code

// --- launch Chrome with unpacked extension ---------------------------------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'browserpod-e2e-profile-'));
const debugPort = 19000 + Math.floor(Math.random() * 2000);
const args = [
  ...(process.env.BP_HEADFUL ? [] : ['--headless=new']),
  '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
  '--disable-features=Translate', `--user-data-dir=${profile}`,
  `--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1',
  // Chrome 137+ ignores --load-extension; CDP Extensions.loadUnpacked is the way.
  '--enable-unsafe-extension-debugging', `--load-extension=${extDir}`,
  '--window-size=1100,800', 'about:blank',
];
const chrome = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
let chromeLog = ''; chrome.stderr.on('data', d => { chromeLog += d; });
const cleanup = () => { try { chrome.kill('SIGKILL'); } catch {} pageSrv.close(); app.srv.close(); };
process.on('exit', cleanup);

async function targets() {
  const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  return r.json();
}
// Load unpacked via CDP (returns our extension id; built-in component
// extensions also expose background.js service workers — match by id).
let extIdLoaded = null;
for (let i = 0; i < 60 && !extIdLoaded; i++) {
  try {
    const ver = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    extIdLoaded = await new Promise((resolve, reject) => {
      const ws = new WebSocket(ver.webSocketDebuggerUrl);
      const t = setTimeout(() => reject(new Error('loadUnpacked timeout')), 10000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: extDir } }));
      ws.onmessage = ev => { const m = JSON.parse(ev.data); clearTimeout(t); ws.close();
        m.result?.id ? resolve(m.result.id) : reject(new Error(JSON.stringify(m).slice(0, 300))); };
      ws.onerror = () => { clearTimeout(t); reject(new Error('browser ws error')); };
    });
  } catch { await sleep(500); }
}
let sw = null;
for (let i = 0; i < 60 && !sw; i++) {
  try { sw = (await targets()).find(t => t.type === 'service_worker' && t.url === `chrome-extension://${extIdLoaded}/background.js`); } catch {}
  if (!sw) await sleep(500);
}
if (!sw) {
  check('extension service worker loads in real Chrome', false,
    'no service_worker target; chrome log tail: ' + chromeLog.slice(-400));
  console.log(JSON.stringify(results, null, 2)); process.exit(1);
}
const extId = new URL(sw.url).host;
check('extension service worker loads in real Chrome', true, sw.url);

// CDP eval in the service worker: set companion + secret like the popup Save does.
function cdpEval(wsUrl, expression, extensionContext = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const contexts = [];
    const timer = setTimeout(() => reject(new Error('cdp timeout')), 15000);
    const sendEval = contextId => ws.send(JSON.stringify({ id: ++id, method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) } }));
    ws.onopen = () => {
      if (!extensionContext) return sendEval();
      ws.send(JSON.stringify({ id: ++id, method: 'Runtime.enable' }));
      setTimeout(() => { // contexts arrive as events after Runtime.enable
        const ctx = contexts.find(c => String(c.origin).startsWith('chrome-extension://')) || contexts[0];
        sendEval(ctx?.id);
      }, 700);
    };
    ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.executionContextCreated') contexts.push(m.params.context);
      if (m.id === id && m.result && ('result' in m.result || m.result.exceptionDetails)) {
        clearTimeout(timer); ws.close();
        if (m.result?.exceptionDetails) reject(new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 300)));
        else resolve(m.result?.result?.value); } };
    ws.onerror = e => { clearTimeout(timer); reject(new Error('cdp ws error')); };
  });
}
await cdpEval(sw.webSocketDebuggerUrl,
  `chrome.storage.local.set({mode:'relay',relay:${JSON.stringify(base)},room:${JSON.stringify(room)},deviceSecret:${JSON.stringify(deviceSecret)},paused:false}).then(()=>'saved')`, true);
check('popup-equivalent storage save (relay+room)', true);

// wait for extension WebSocket to relay
let online = false;
for (let i = 0; i < 40 && !online; i++) {
  const h = await (await fetch(base + '/health')).json(); online = h.extensionOnline;
  if (!online) await sleep(500);
}
check('extension connects to relay over WebSocket (extensionOnline)', online);

// --- pair agent (read+control, NOT evaluate/cookies) ------------------------
const pair = await (await fetch(base + '/pair?room=' + room, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ code: await newCode(['browser:read', 'browser:control']), name: 'e2e-agent', scopes: ['browser:read', 'browser:control'] }) })).json();
check('pair agent read+control', !!pair.token, JSON.stringify(pair.scopes));
let rpcId = 0;
async function rpc(method, params, token = pair.token) {
  const r = await fetch(base + '/mcp?room=' + room, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function tool(name, args = {}, token = pair.token) {
  const { body } = await rpc('tools/call', { name, arguments: args }, token);
  const c = body?.result?.content || [];
  const text = c.find(x => x.type === 'text')?.text;
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { isError: !!body?.result?.isError, error: body?.error, out: parsed, image: c.find(x => x.type === 'image')?.data };
}

const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
check('MCP initialize', init.body?.result?.serverInfo?.name === 'browserpod', JSON.stringify(init.body?.result?.serverInfo));
const list = await rpc('tools/list');
const names = (list.body?.result?.tools || []).map(t => t.name);
check('tools/list scoped (evaluate+cookies hidden)', names.length === 20 && !names.includes('browser_evaluate') && !names.includes('browser_cookies'), names.join(','));

let r = await tool('browser_status');
check('browser_status extensionOnline', r.out?.extensionOnline === true, JSON.stringify(r.out?.clients));
r = await tool('browser_tabs');
check('browser_tabs', Array.isArray(r.out) && r.out.length >= 1, JSON.stringify(r.out).slice(0, 160));
r = await tool('browser_navigate', { url: pageUrl });
check('browser_navigate', r.out?.title === 'BrowserPod E2E', JSON.stringify(r.out));
const tabId = r.out?.tabId;
r = await tool('browser_snapshot', { tabId });
const els = r.out?.elements || [];
const input = els.find(e => e.name.includes('name input'));
const button = els.find(e => e.name.includes('Go button'));
check('browser_snapshot refs', !!input && !!button && r.out.text.includes('Hello BrowserPod'),
  els.map(e => `${e.ref}:${e.tag}:${e.name}`).join(' | '));
r = await tool('browser_screenshot', { tabId });
const png = r.image ? Buffer.from(r.image, 'base64') : null;
const pngOk = png && png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
check('browser_screenshot PNG', pngOk, png ? `${png.length} bytes ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : 'no image');
if (evidenceDir && pngOk) { fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'e2e-screenshot.png'), png); }

const secretText = 'typed-secret-' + Math.random().toString(36).slice(2, 10);
r = await tool('browser_type', { tabId, ref: input.ref, text: secretText });
check('browser_type (length only echoed)', r.out?.typedLength === secretText.length && !JSON.stringify(r.out).includes(secretText), JSON.stringify(r.out));
r = await tool('browser_key', { tabId, key: 'Enter' });
check('browser_key Enter', !r.isError, JSON.stringify(r.out));
r = await tool('browser_wait', { tabId, text: 'entered', ms: 5000 });
check('browser_wait text entered', r.out?.found === 'entered', JSON.stringify(r.out));
r = await tool('browser_click', { tabId, ref: button.ref });
check('browser_click ref', !r.isError, JSON.stringify(r.out));
r = await tool('browser_wait', { tabId, text: 'clicked:true', ms: 5000 });
check('click handler + fetch ran', r.out?.found === 'clicked:true', JSON.stringify(r.out));
r = await tool('browser_scroll', { tabId, dy: 1200 });
check('browser_scroll', !r.isError, JSON.stringify(r.out));
r = await tool('browser_console', { tabId });
check('browser_console captures page logs', JSON.stringify(r.out).includes('go-clicked'), JSON.stringify(r.out?.messages).slice(0, 200));
r = await tool('browser_network', { tabId });
check('browser_network captures /api/ping 200', (r.out?.requests || []).some(x => x.url.includes('/api/ping') && x.status === 200),
  JSON.stringify(r.out?.requests).slice(0, 200));
// PodLink realtime: observe snapshot->diff, local script, screencast, interrupt.
r = await tool('browser_observe', { tabId });
const domBackend = evidenceName === 'e2e-dom'; // no debugger permission: DOM-only, no AX/screencast
check('browser_observe snapshot+seq+AX', r.out?.type === 'snapshot' && r.out?.seq >= 1 && (domBackend ? r.out?.axNodes === 0 : r.out?.axNodes > 0),
  JSON.stringify({type:r.out?.type,seq:r.out?.seq,ax:r.out?.axNodes,els:r.out?.elements?.length}));
const seq1 = r.out?.seq;
r = await tool('browser_observe', { tabId, sinceSeq: seq1 });
check('browser_observe diff on matching sinceSeq', r.out?.type === 'diff' && r.out?.baseSeq === seq1 && r.out?.seq === seq1 + 1,
  JSON.stringify({type:r.out?.type,seq:r.out?.seq,base:r.out?.baseSeq}));
r = await tool('browser_run', { tabId, sinceSeq: r.out?.seq, steps: [
  { intent: 'tap', target: { name: 'Go button' } },
  { intent: 'wait', text: 'clicked:true', timeoutMs: 5000 },
  { intent: 'assert', text: 'clicked:true' },
  { intent: 'read' },
]});
check('browser_run local script ok + observe diff', r.out?.ok === true && r.out?.results?.length === 4 && !!r.out?.observe,
  JSON.stringify(r.out).slice(0, 300));
r = await tool('browser_run', { tabId, steps: [{ intent: 'tap', target: { name: 'no-such-thing-xyz' } }] });
check('browser_run divergence stops, named', r.out?.ok === false && /not_found/.test(r.out?.error || ''),
  JSON.stringify(r.out).slice(0, 200));
r = await tool('browser_screencast', { tabId, action: 'start', quality: 50 });
check('browser_screencast start running', domBackend ? /screencast_requires_cdp/.test(JSON.stringify(r.out) + JSON.stringify(r.error || '')) : r.out?.running === true, JSON.stringify(r.out));
await tool('browser_click', { tabId, ref: button.ref }); // repaint => frame
await new Promise(res => setTimeout(res, 800));
r = await tool('browser_screencast', { tabId, action: 'frame' });
check('browser_screencast latest frame or honest null', r.out?.frame === null || !!r.image,
  JSON.stringify({frameSeq:r.out?.frameSeq,dropped:r.out?.dropped,img:!!r.image}));
r = await tool('browser_screencast', { tabId, action: 'stop' });
check('browser_screencast stop', r.out?.running === false, JSON.stringify(r.out));
r = await tool('browser_interrupt', { tabId });
check('browser_interrupt revokes lease', r.out?.lease?.owner === null, JSON.stringify(r.out));

r = await tool('browser_evaluate', { tabId, script: '1+1' });
check('browser_evaluate gated scope_required', !!r.error && String(r.error.message).includes('scope_required'), JSON.stringify(r.error));

// --- full tool-surface coverage ---------------------------------------------
await tool('browser_key', { tabId, key: '5' });
await sleep(300);
r = await tool('browser_console', { tabId });
check('browser_key digit maps to Digit5 code', JSON.stringify(r.out).includes('keycode:Digit5'),
  JSON.stringify(r.out?.messages).slice(-160));

r = await tool('browser_type', { tabId, ref: input.ref, text: 'x', submit: true });
r = await tool('browser_wait', { tabId, text: 'entered', ms: 5000 });
check('browser_type submit:true fires Enter', r.out?.found === 'entered', JSON.stringify(r.out));

r = await tool('browser_click', { tabId, x: button.x, y: button.y });
check('browser_click x/y', !r.isError, JSON.stringify(r.out));
r = await tool('browser_wait', { tabId, text: 'clicked:true', ms: 5000 });
check('x/y click hit the button', r.out?.found === 'clicked:true', JSON.stringify(r.out));

r = await tool('browser_scroll', { tabId, ref: button.ref });
check('browser_scroll to ref', r.out?.scrolledTo === button.ref, JSON.stringify(r.out));

const dl = els.find(e => e.tag === 'a' && e.name === 'dl');
check('download link present in snapshot', !!dl, els.map(e => e.ref + ':' + e.tag).join(','));
await tool('browser_click', { tabId, ref: dl?.ref });
// chrome populates download filename asynchronously; on slow CI runners a
// fixed sleep is not enough - poll until the item materializes
let dlHit = null;
for (let i = 0; i < 20 && !dlHit; i++) {
  await sleep(400);
  r = await tool('browser_downloads', {});
  dlHit = (r.out || []).find(d => d.filename.endsWith(`e2e-${runId}.json`));
}
check('browser_downloads lists downloaded file', !!dlHit, JSON.stringify(r.out).slice(0, 200));

r = await tool('browser_navigate', { url: pageUrl, newTab: true });
check('browser_navigate newTab', Number.isInteger(r.out?.tabId), JSON.stringify(r.out));
await tool('browser_tab_close', { tabId: r.out?.tabId });

r = await tool('browser_tab_new', { url: pageUrl });
const tabId2 = r.out?.tabId;
check('browser_tab_new', Number.isInteger(tabId2), JSON.stringify(r.out));
await tool('browser_tab_focus', { tabId: tabId2 });
r = await tool('browser_tabs', {});
check('browser_tab_focus activates tab', (r.out || []).find(t => t.tabId === tabId2)?.active === true,
  JSON.stringify(r.out).slice(0, 160));
await tool('browser_tab_close', { tabId: tabId2 });
r = await tool('browser_tabs', {});
check('browser_tab_close removes tab', !(r.out || []).some(t => t.tabId === tabId2),
  JSON.stringify(r.out).slice(0, 160));

// gated scopes exercised positively via a second paired client
const pair2 = await (await fetch(base + '/pair?room=' + room, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ code: await newCode(['browser:evaluate', 'browser:cookies']), name: 'e2e-agent-gated',
    scopes: ['browser:evaluate', 'browser:cookies'] }) })).json();
check('pair gated client (fresh single-use code)', !!pair2.token, JSON.stringify(pair2.scopes));
r = await tool('browser_evaluate', { tabId, script: '20+22' }, pair2.token);
check('browser_evaluate returns result', r.out?.result === 42, JSON.stringify(r.out));
r = await tool('browser_cookies', { url: pageUrl }, pair2.token);
check('browser_cookies returns values', (r.out || []).some(c => c.name === 'e2e-cookie' && c.value === 'crumb'),
  JSON.stringify(r.out).slice(0, 200));
r = await tool('browser_cookies', { url: pageUrl });
check('browser_cookies gated scope_required', !!r.error && String(r.error.message).includes('scope_required'),
  JSON.stringify(r.error));

const ping = await rpc('ping', {});
check('MCP ping', ping.status === 200 && ping.body?.result !== undefined, JSON.stringify(ping.body));
const notif = await fetch(base + '/mcp?room=' + room, { method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pair.token },
  body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
check('notification gets 202, no body', notif.status === 202, 'status ' + notif.status);

// --- relay endpoint auth coverage -------------------------------------------
const b1 = await fetch(base + '/status?room=' + room, { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: '{"secret":"wrong"}' });
check('relay status rejects wrong device secret', b1.status === 401, 'status ' + b1.status);
const b2 = await fetch(base + '/revoke?room=' + room, { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: '{"secret":"wrong"}' });
check('relay revoke rejects wrong device secret', b2.status === 401, 'status ' + b2.status);
const b3 = await fetch(base + '/pair?room=' + room, { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ code: '000000', name: 'x', scopes: ['browser:read'] }) });
check('relay pair rejects bad code', b3.status === 401, 'status ' + b3.status);

// two parallel calls over the extension WebSocket
const [par1, par2] = await Promise.all([tool('browser_tabs'), tool('browser_downloads')]);
check('parallel calls drain via relay socket', Array.isArray(par1.out) && Array.isArray(par2.out),
  JSON.stringify(par1.error || par2.error || ''));

// MCP-side timeout while the tool still runs in the extension: the late result
// is dropped and the bridge must stay functional.
r = await tool('browser_wait', { tabId, ms: 25000 }); // relay timeoutMs is 20s
check('MCP call times out while tool still runs',
  r.isError && JSON.stringify(r.out).includes('extension_timeout'), JSON.stringify(r.out));
r = await tool('browser_tabs');
check('relay survives post-timeout result', Array.isArray(r.out), JSON.stringify(r.error));

// typed text must not be in activity log / status
r = await tool('browser_status');
check('typed text absent from activity log + status', !JSON.stringify(r.out).includes(secretText),
  'activity: ' + JSON.stringify(r.out?.recentActivity).slice(0, 200));
check('transport status direct|relay + RTT reported', r.out?.transport?.path === 'relay' && r.out?.transport?.online === true,
  JSON.stringify(r.out?.transport));

// pause kill switch via popup page (real popup.html click), then resume.
// Polls instead of fixed sleeps - Windows runners are slow enough that the
// popup load, storage write and pause POST outrun hardcoded delays.
async function openPopupAndClick(buttonId) {
  const t = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?chrome-extension://${extId}/popup.html`, { method: 'PUT' })).json();
  try {
    // quick non-awaitPromise evals only: a long awaited promise can be lost
    // forever if the still-committing extension page destroys the js context
    const quick = async (expr) => {
      try { return await cdpEval(t.webSocketDebuggerUrl, expr); } catch { return undefined; }
    };
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      ready = await quick(`document.readyState==='complete'&&!!document.getElementById('${buttonId}')`) === true;
      if (!ready) await sleep(200);
    }
    if (!ready) return 'popup_not_ready';
    await quick(`document.getElementById('${buttonId}').click(); 'clicked'`);
    for (let i = 0; i < 40; i++) {
      const m = await quick(`document.getElementById('msg').textContent`);
      if (m) return m;
      await sleep(200);
    }
    return '';
  } finally {
    await fetch(`http://127.0.0.1:${debugPort}/json/close/${t.id}`).catch(() => {});
  }
}
let msg = await openPopupAndClick('pause');
check('popup Pause kill switch', String(msg).includes('Paused'), msg);
let pausedErr = null;
for (let i = 0; i < 10 && !pausedErr; i++) {
  r = await tool('browser_tabs');
  if (r.error && String(r.error.message).includes('paused')) pausedErr = r.error;
  else await sleep(300);
}
check('paused: MCP tools refused', !!pausedErr, JSON.stringify(pausedErr || r.error || r.out));

// capture gate: page activity while paused must not be recorded (either backend)
const bpTargets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
const pageTarget = bpTargets.find(t => t.type === 'page' && t.url.startsWith(pageUrl));
check('test tab reachable via harness CDP', !!pageTarget, (bpTargets.length || 0) + ' targets');
await cdpEval(pageTarget.webSocketDebuggerUrl,
  `console.log('e2e-paused-${runId}');fetch('paused-${runId}.txt').catch(()=>{});'noise'`).catch(() => {});
await sleep(800);
msg = await openPopupAndClick('pause');
check('popup Resume', String(msg).includes('Resumed'), msg);
let resumed = false;
for (let i = 0; i < 10 && !resumed; i++) {
  r = await tool('browser_tabs');
  if (Array.isArray(r.out)) resumed = true;
  else await sleep(300);
}
check('resumed: tools work again', resumed, JSON.stringify(r.error || ''));

await sleep(500); // capture gate reopens via storage.onChanged
await cdpEval(pageTarget.webSocketDebuggerUrl,
  `console.log('e2e-resumed-${runId}');fetch('resumed-${runId}.txt').catch(()=>{});'noise'`).catch(() => {});
await sleep(800);
r = await tool('browser_console', { tabId });
check('capture gate: console dropped while paused', !JSON.stringify(r.out).includes(`e2e-paused-${runId}`), JSON.stringify(r.out?.messages).slice(-140));
check('capture gate: console captured after resume', JSON.stringify(r.out).includes(`e2e-resumed-${runId}`), JSON.stringify(r.out?.messages).slice(-140));
r = await tool('browser_network', { tabId });
check('capture gate: request dropped while paused', !JSON.stringify(r.out).includes(`paused-${runId}.txt`), JSON.stringify(r.out?.requests).slice(-140));
check('capture gate: request captured after resume', JSON.stringify(r.out).includes(`resumed-${runId}.txt`), JSON.stringify(r.out?.requests).slice(-140));

// revoke -> 401
const rev = await fetch(base + '/revoke?room=' + room, { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ secret: deviceSecret }) });
check('revoke all clients', rev.status === 200, 'status ' + rev.status);
const after = await rpc('tools/list');
check('revoked token gets 401', after.status === 401, 'status ' + after.status);

const summary = { at: new Date().toISOString(), chromeBin: path.basename(chromeBin),
  chromeVersion: process.env.CHROME_VERSION || null, headful: !!process.env.BP_HEADFUL,
  extensionId: extId, passed: results.filter(x => x.ok).length, total: results.length, results };
console.log(`\n${summary.passed}/${summary.total} checks passed`);
if (evidenceDir) { fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, evidenceName + '.json'), JSON.stringify(summary, null, 2)); }
cleanup();
process.exit(process.exitCode || 0);
