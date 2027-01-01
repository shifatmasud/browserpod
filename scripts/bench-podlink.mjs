// BrowserPod PodLink local bench: pure compute + simulated 10-step flow.
// Adapter delays are explicit assumptions (local CDP/scripting/storage RTT),
// counted from the serial awaits in extension/background.js + podlink.js.
await import('../extension/podlink.js');
const P = globalThis.PodLink;
const now = () => performance.now();
function bench(name, n, fn) {
  fn(); // warm
  const t0 = now(); for (let i = 0; i < n; i++) fn();
  const ms = (now() - t0) / n;
  console.log(`${name}: ${ms.toFixed(4)} ms/op (${n} iters)`);
  return ms;
}
const els = n => Array.from({ length: n }, (_, i) => ({
  ref: 'e' + i, tag: i % 3 ? 'button' : 'input', role: '', type: i % 3 ? '' : 'text',
  name: 'Item ' + i, x: 100 + i, y: 50 + i, disabled: false, focused: false, checked: false }));
const snapA = { url: 'https://x.test/', title: 'X', text: 'hello '.repeat(100), elements: els(300) };
const elsB = els(300); elsB[5] = { ...elsB[5], name: 'Item 5 changed', x: 999 };
elsB.push({ ref: 'e300', tag: 'button', role: '', type: '', name: 'New', x: 1, y: 2 });
const snapB = { ...snapA, text: snapA.text + ' results', elements: elsB };

bench('diff 300 nodes (1 rename+1 add)', 2000, () => {
  const plane = new P.StatePlane({}); plane.emit(snapA); plane.emit(snapB);
});
{ const plane = new P.StatePlane({}); const m1 = plane.emit(snapA); const m2 = plane.emit(snapB);
  console.log(`snapshot JSON: ${JSON.stringify(m1).length} B, diff JSON: ${JSON.stringify(m2).length} B`); }
bench('normalize+diff via observe 300 nodes', 2000, () => {
  const plane = new P.StatePlane({}); const m = plane.observe(snapA, null); plane.observe(snapB, m.seq);
});

// Screencast: frame availability latency when ack RTT = A ms.
for (const ackMs of [0, 2, 10]) {
  const s = new P.ScreencastSession({ ack: () => new Promise(r => setTimeout(r, ackMs)) });
  s.start();
  const t0 = now(); const p = s.onFrame({ data: 'x'.repeat(40000), sessionId: 1 });
  const visibleAt = s.latest() ? 0 : null;
  await p;
  console.log(`screencast onFrame ack=${ackMs}ms: latest visible ${visibleAt === 0 ? 'immediately (0ms)' : 'only after ack'}, onFrame resolved ${(now() - t0).toFixed(2)} ms`);
}

// runScript pure overhead, zero-cost adapter, 10 steps.
const steps10 = [
  { intent: 'tap', target: { name: 'Item 1' } },
  { intent: 'type', target: { name: 'Item 3' }, text: 'query' },
  { intent: 'key', key: 'Enter' },
  { intent: 'wait', text: 'results', timeoutMs: 5000 },
  { intent: 'tap', target: { name: 'Item 7' } },
  { intent: 'scroll', dy: 600 },
  { intent: 'tap', target: { name: 'Item 10' } },
  { intent: 'type', target: { name: 'Item 12' }, text: 'more', submit: true },
  { intent: 'wait', text: 'results', timeoutMs: 5000 },
  { intent: 'read' },
];
const zeroAdapter = {
  snapshot: async () => snapB, click: async () => {}, type: async () => {},
  key: async () => {}, scroll: async () => {}, navigate: async () => {},
};
{ const t0 = now(); const N = 200;
  for (let i = 0; i < N; i++) await P.runScript(steps10, zeroAdapter, {});
  console.log(`runScript 10-step pure overhead (zero-cost adapter): ${((now() - t0) / N).toFixed(3)} ms/flow`); }

// Simulated flow: count serial round-trips per step from background.js.
// Costs (ms): scripting execIn, CDP command, storage cfg read, tabs query.
function simulate(costs, patched) {
  const { exec, cdp, storage, tabs } = costs;
  let total = 0; const rows = [];
  const add = (label, ms) => { total += ms; rows.push([label, ms]); };
  // runTool preamble: cfg + guard activeTab + badge + overlay (not for run? overlay shown, run not excluded)
  add('runTool preamble cfg+guard+badge+overlay', storage + tabs + (patched ? 0 : exec + 1));
  let snapClean = false; // SnapshotCache: wait/read snapshot reused until input
  for (const s of steps10) {
    let ms = patched ? 0 : storage; // beforeStep cfg() per step
    const snapCost = patched && snapClean ? 0 : exec;
    if (s.intent === 'tap') {
      ms += snapCost;                   // adapter.snapshot (DOM, maybe cached)
      ms += exec;                       // refCenter execIn
      ms += patched ? 0 : exec;         // showPointer awaited
      ms += patched ? cdp : 3 * cdp;    // mouseMoved/Pressed/Released serial vs pipelined
    } else if (s.intent === 'type') {
      ms += snapCost;                   // snapshot
      ms += exec;                       // refCenter
      ms += patched ? cdp : 2 * cdp;    // press/release
      ms += cdp;                        // Input.insertText
      if (s.submit) ms += patched ? cdp : 2 * cdp; // key down/up
    } else if (s.intent === 'key') {
      ms += patched ? cdp : 2 * cdp;
    } else if (s.intent === 'wait') {
      ms += patched ? exec : snapCost + 25; // event wait: 1 evaluate arm, 0 quantization; old: snapshot + avg 50/2 poll quantization
    } else if (s.intent === 'scroll') {
      ms += (patched ? 0 : exec) + cdp; // showPointer + wheel
    } else if (s.intent === 'read') {
      ms += snapCost;
    }
    snapClean = s.intent === 'wait' || s.intent === 'read';
    add(s.intent, ms);
  }
  // final collectState: DOM exec + Accessibility.enable + getFullAXTree
  add('final collectState DOM+AX', patched ? Math.max(exec, 2 * cdp) : exec + 2 * cdp);
  return { total, rows };
}
for (const [label, costs] of [
  ['fast local (exec=3,cdp=1,storage=1,tabs=1)', { exec: 3, cdp: 1, storage: 1, tabs: 1 }],
  ['typical (exec=8,cdp=3,storage=2,tabs=2)', { exec: 8, cdp: 3, storage: 2, tabs: 2 }],
  ['slow/heavy page (exec=25,cdp=8,storage=5,tabs=5)', { exec: 25, cdp: 8, storage: 5, tabs: 5 }],
]) {
  const cur = simulate(costs, false), pat = simulate(costs, true);
  console.log(`\n10-step simulated flow ${label}: current ${cur.total.toFixed(0)} ms -> patched ${pat.total.toFixed(0)} ms (save ${(cur.total - pat.total).toFixed(0)} ms, ${((1 - pat.total / cur.total) * 100).toFixed(0)}%)`);
  console.log('  current rows:', cur.rows.map(([l, m]) => `${l}=${m}`).join(' '));
}
console.log('\nMuse browser comparison: 10 steps = 10 model turns (screenshot+decide+act each).');
for (const turnS of [3, 8, 15]) console.log(`  model turn ${turnS}s/step -> ${turnS * 10}s/flow vs PodLink 1 turn + local script above`);


// Speculative prep + wake discipline + freshness (v0.2.7): counted, not timed.
{ let fetches = 0;
  const cache = new P.SnapshotCache({ maxAgeMs: 10000 });
  const fetch = async () => { fetches++; return snapB; };
  await cache.prep(fetch); await cache.get(fetch);
  console.log(`speculative prep: prep+get snapshot fetches = ${fetches} (1 = deduped, prep overlaps wait)`);
  const idlePings = Array.from({ length: 180 }, (_, i) =>
    P.keepaliveDue({ lastPingAt: i * 20000, now: (i + 1) * 20000 })).filter(Boolean).length;
  const leasedPings = Array.from({ length: 180 }, (_, i) =>
    P.keepaliveDue({ leaseActive: true, lastPingAt: i * 20000, now: (i + 1) * 20000 })).filter(Boolean).length;
  console.log(`keepalive pings/hour/link: idle ${idlePings} (was 180), leased ${leasedPings}`);
  const plane = new P.StatePlane({});
  plane.observe({ ...snapA, capturedAt: 2000 }, null);
  const stale = plane.observe({ ...snapB, capturedAt: 1000 }, 1);
  console.log(`stale capture: type=${stale.type} seq=${stale.seq} (fresh tree kept, seq frozen)`);
}

// --- Transport bench: MEASURED loopback direct WS vs long-poll ----------
// Real companion server on 127.0.0.1, fake extension answering instantly.
// This measures transport only (no Chrome, no page): direct persistent
// socket dispatch RTT vs long-poll dispatch RTT, 100 commands each.
{
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { createServer } = await import('../companion/server.mjs');
  const pct = (a, q) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))];
  async function benchTransport(label, connectExt) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-bench-'));
    const app = createServer({ stateDir: dir, bridgeSecret: 'bench-secret', timeoutMs: 10000, pollTimeoutMs: 25000 });
    const addr = await app.listen(0); const base = `http://127.0.0.1:${addr.port}`;
    const { token } = await (await fetch(base + '/pair', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: app.pairingCode(), scopes: ['browser:read'] }) })).json();
    const stop = await connectExt(base, addr.port);
    const call = async () => {
      const t0 = now();
      const r = await fetch(base + '/mcp', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'browser_tabs', arguments: {} } }) });
      await r.json(); return now() - t0;
    };
    await call(); // warm
    const times = [];
    for (let i = 0; i < 100; i++) times.push(await call());
    console.log(`${label}: dispatch RTT p50 ${pct(times, 0.5).toFixed(2)} ms, p95 ${pct(times, 0.95).toFixed(2)} ms (100 cmds, loopback, fake ext)`);
    await stop(); app.srv.close();
    return times;
  }
  await benchTransport('direct persistent WS (measured)', async (base, port) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/bridge/ws`);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const ready = new Promise(res => ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.type === '__bp_auth_ok') res();
      if (m.id && m.tool) ws.send(JSON.stringify({ id: m.id, result: { ok: true } }));
    }));
    ws.send(JSON.stringify({ type: '__bp_auth', secret: 'bench-secret', path: 'direct' }));
    await ready;
    // keepalive ping RTT on the same socket
    const pings = [];
    for (let i = 0; i < 50; i++) {
      const t0 = now();
      await new Promise(res => {
        const h = e => { const m = JSON.parse(e.data);
          if (m.type === '__bp_pong' && m.seq === i) { ws.removeEventListener('message', h); res(); } };
        ws.addEventListener('message', h);
        ws.send(JSON.stringify({ type: '__bp_ping', seq: i, t: Date.now(), rttMs: null }));
      });
      pings.push(now() - t0);
    }
    console.log(`direct keepalive ping RTT p50 ${pct(pings, 0.5).toFixed(2)} ms, p95 ${pct(pings, 0.95).toFixed(2)} ms (50 pings, loopback)`);
    return async () => ws.close();
  });
  await benchTransport('legacy long-poll (measured)', async (base) => {
    let stop = false;
    (async () => { while (!stop) { try {
      const r = await fetch(base + '/bridge/poll', { headers: { 'x-browserpod-bridge': 'bench-secret' } });
      const cmd = await r.json();
      if (cmd.id) await fetch(base + '/bridge/result', { method: 'POST',
        headers: { 'x-browserpod-bridge': 'bench-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cmd.id, result: { ok: true } }) });
    } catch { await new Promise(r => setTimeout(r, 10)); } } })();
    await new Promise(r => setTimeout(r, 100));
    return async () => { stop = true; };
  });
  console.log('relay RTT: not measured here (needs deployed Worker + real Chrome); status reports it live via keepalive.');
  console.log('event wait vs settle poll (simulated): condition lands uniformly in a 50ms poll window => avg 25ms, p95 ~47ms quantization; MutationObserver event wait = 0 quantization + 1 evaluate arm.');
}
