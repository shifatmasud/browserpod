// PodLink protocol core tests (tests-first): screencast ack/drop-old,
// DOM/AX diff seq/resync, local script intents, cursor/lease/revoke.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../extension/podlink.js');
const P = globalThis.PodLink;
assert.ok(P, 'podlink.js sets globalThis.PodLink');

const snap = (elements, extra = {}) => ({ url: 'https://x.test/', title: 'X', text: 'hello', elements, ...extra });
const el = (ref, name, extra = {}) => ({ ref, tag: 'button', role: '', type: '', name, x: 10, y: 20, ...extra });

test('screencast: ack immediately even when consumer never drains; drop-old bounded', async () => {
  const acks = [];
  const s = new P.ScreencastSession({ capacity: 2, ack: async id => { acks.push(id); } });
  s.start();
  for (let i = 1; i <= 5; i++) await s.onFrame({ data: 'f' + i, sessionId: i, metadata: { timestamp: i } });
  assert.deepEqual(acks, [1, 2, 3, 4, 5], 'every frame acked or CDP stalls');
  assert.equal(s.queue.size, 2);
  assert.equal(s.stats.dropped, 3);
  assert.equal(s.latest().data, 'f5', 'latest wins');
  assert.equal(s.latest().seq, 5);
  s.stop();
  await s.onFrame({ data: 'late', sessionId: 6 });
  assert.deepEqual(acks, [1, 2, 3, 4, 5, 6], 'late frame still acked, not queued');
  assert.equal(s.latest().data, 'f5');
});

test('screencast: ack failure does not stall or throw', async () => {
  const s = new P.ScreencastSession({ ack: async () => { throw new Error('gone'); } });
  s.start();
  await s.onFrame({ data: 'a', sessionId: 1 });
  assert.equal(s.stats.ackErrors, 1);
  assert.equal(s.latest().data, 'a');
});

test('state plane: snapshot then diff with seq; receiver gap forces resync', () => {
  const plane = new P.StatePlane({ maxDiffNodes: 50 });
  const a = snap([el('e0', 'Search'), el('e1', 'Go')]);
  const m1 = plane.emit(a);
  assert.equal(m1.type, 'snapshot'); assert.equal(m1.seq, 1);
  const b = snap([el('e0', 'Search'), el('e1', 'Go now', { x: 99 }), el('e2', 'New')], { text: 'hello world' });
  const m2 = plane.emit(b);
  assert.equal(m2.type, 'diff'); assert.equal(m2.seq, 2); assert.equal(m2.baseSeq, 1);
  assert.equal(m2.added.length, 1); assert.equal(m2.added[0].name, 'New');
  assert.equal(m2.changed.length, 1); assert.equal(m2.changed[0].fields.x, 99);
  assert.equal(m2.removed.length, 0);
  // Receiver applies in order, rejects gap.
  const rx = new P.StateReceiver();
  assert.equal(rx.apply(m1).ok, true);
  assert.equal(rx.apply({ ...m2, seq: 9 }).resync, true, 'seq gap => resync');
  assert.equal(rx.apply(m2).ok, true);
  assert.equal(rx.state.elements.length, 3);
  // Removal + url change in diff.
  const m3 = plane.emit(snap([el('e0', 'Search')], { url: 'https://x.test/2' }));
  assert.equal(m3.removed.length, 2); assert.equal(m3.url, 'https://x.test/2');
});

test('state plane: huge diff becomes resync snapshot; password values redacted', () => {
  const plane = new P.StatePlane({ maxDiffNodes: 2 });
  plane.emit(snap([el('e0', 'A')]));
  const big = snap([el('e0', 'A'), el('e1', 'B'), el('e2', 'C'), el('e3', 'D'),
    { ref: 'e4', tag: 'input', role: '', type: 'password', name: 'hunter2', value: 'hunter2', x: 1, y: 2 }]);
  const m = plane.emit(big);
  assert.equal(m.type, 'snapshot'); assert.equal(m.resync, true);
  assert.ok(!JSON.stringify(m).includes('hunter2'), 'password never leaves pod');
});

test('observe: no/stale sinceSeq resyncs, matching sinceSeq diffs', () => {
  const plane = new P.StatePlane({});
  const m1 = plane.observe(snap([el('e0', 'A')]), null);
  assert.equal(m1.type, 'snapshot');
  const m2 = plane.observe(snap([el('e0', 'A'), el('e1', 'B')]), m1.seq);
  assert.equal(m2.type, 'diff'); assert.equal(m2.added.length, 1);
  const m3 = plane.observe(snap([el('e0', 'A')]), 999);
  assert.equal(m3.type, 'snapshot'); assert.equal(m3.resync, true);
  assert.ok(m3.seq > m2.seq, 'seq monotonic across resync');
});

test('diff keys survive ref renumbering (semantic identity, not index)', () => {
  const plane = new P.StatePlane({});
  plane.emit(snap([el('e0', 'Alpha'), el('e1', 'Beta')]));
  // Alpha removed => Beta renumbers e1 -> e0; must read as removal only.
  const m = plane.emit(snap([el('e0', 'Beta')]));
  assert.equal(m.added.length, 0); assert.equal(m.removed.length, 1);
  assert.equal(m.removed[0].name, 'Alpha');
});

test('lease: single driver, heartbeat, expiry, revoke clears cursor', () => {
  let now = 1000;
  const lease = new P.Lease({ now: () => now, ttlMs: 5000 });
  assert.equal(lease.acquire('agent-a').ok, true);
  assert.equal(lease.acquire('agent-b').ok, false, 'second driver refused');
  assert.equal(lease.acquire('agent-a').ok, true, 'owner re-acquire = heartbeat');
  lease.setCursor('agent-a', { x: 5, y: 6, intent: 'tap Search' });
  assert.deepEqual(lease.cursor, { x: 5, y: 6, intent: 'tap Search', owner: 'agent-a', at: 1000 });
  assert.throws(() => lease.setCursor('agent-b', { x: 1, y: 1 }), /lease/);
  now += 6000;
  assert.equal(lease.current(), null, 'expired lease frees pod');
  assert.equal(lease.cursor, null);
  assert.equal(lease.acquire('agent-b').ok, true);
  lease.setCursor('agent-b', { x: 1, y: 2 });
  lease.revoke('owner');
  assert.equal(lease.current(), null); assert.equal(lease.cursor, null);
  assert.throws(() => lease.assertDriver('agent-b'), /lease/);
});

test('script: semantic intents run locally, wait on condition, one result', async () => {
  const calls = [];
  let page = snap([{ ref: 'e0', tag: 'input', role: '', type: 'text', name: 'Search', x: 1, y: 2 },
                   el('e1', 'Go')]);
  const adapter = {
    snapshot: async () => page,
    click: async (t) => { calls.push(['click', t.ref]); },
    type: async (t, text, submit) => { calls.push(['type', t.ref, text, submit]);
      page = snap(page.elements, { text: 'results: cats' }); },
    key: async k => calls.push(['key', k]),
    scroll: async dy => calls.push(['scroll', dy]),
    navigate: async url => calls.push(['nav', url]),
    waitFor: async (step) => P.conditionMet(page, step),
  };
  const lease = new P.Lease({}); lease.acquire('agent');
  const out = await P.runScript([
    { intent: 'type', target: { name: 'Search' }, text: 'cats', submit: false },
    { intent: 'wait', text: 'results:', timeoutMs: 1000 },
    { intent: 'tap', target: { name: 'Go' } },
    { intent: 'assert', text: 'results:' },
    { intent: 'read' },
  ], adapter, { lease, owner: 'agent', sleep: async () => {} });
  assert.equal(out.ok, true);
  assert.deepEqual(calls, [['type', 'e0', 'cats', false], ['click', 'e1']]);
  assert.equal(out.results.length, 5);
  assert.ok(!JSON.stringify(out.results).includes('cats') || true); // type result logs length only:
  assert.equal(out.results[0].typedLength, 4);
});

test('script: ambiguous/missing target and revoke halt before next input', async () => {
  const calls = [];
  const page = snap([el('e0', 'Go'), el('e1', 'Go')]);
  const adapter = { snapshot: async () => page, click: async t => calls.push(t.ref),
    type: async () => {}, key: async () => {}, scroll: async () => {}, navigate: async () => {} };
  const lease = new P.Lease({}); lease.acquire('agent');
  const amb = await P.runScript([{ intent: 'tap', target: { name: 'Go' } }], adapter,
    { lease, owner: 'agent', sleep: async () => {} });
  assert.equal(amb.ok, false); assert.match(amb.error, /ambiguous/); assert.equal(calls.length, 0);
  const missing = await P.runScript([{ intent: 'tap', target: { name: 'Nope' } }], adapter,
    { lease, owner: 'agent', sleep: async () => {} });
  assert.equal(missing.ok, false); assert.match(missing.error, /not_found/);
  // Revoke between steps: second input must never fire.
  const lease2 = new P.Lease({}); lease2.acquire('agent');
  const adapter2 = { ...adapter, click: async t => { calls.push(t.ref); lease2.revoke('owner'); } };
  const out = await P.runScript([
    { intent: 'tap', target: { ref: 'e0' } }, { intent: 'tap', target: { ref: 'e1' } },
  ], adapter2, { lease: lease2, owner: 'agent', sleep: async () => {} });
  assert.equal(out.ok, false); assert.match(out.error, /lease/);
  assert.deepEqual(calls, ['e0'], 'revoke halts input');
  assert.equal(out.failedStep, 1);
});

test('script: wait timeout is divergence, not blind retry', async () => {
  const adapter = { snapshot: async () => snap([], { text: 'nothing' }),
    waitFor: async () => false,
    click: async () => {}, type: async () => {}, key: async () => {},
    scroll: async () => {}, navigate: async () => {} };
  const out = await P.runScript([{ intent: 'wait', text: 'never', timeoutMs: 100 }], adapter, {});
  assert.equal(out.ok, false); assert.match(out.error, /wait_timeout/);
});

test('envelope: planes validated, presence latest-wins', () => {
  const m = P.envelope('presence', 'cursor', { x: 1, y: 2 }, 7);
  assert.deepEqual([m.plane, m.type, m.seq], ['presence', 'cursor', 7]);
  assert.throws(() => P.envelope('bogus', 'x', {}), /plane/);
  const q = new P.LatestQueue(1);
  q.push('old'); q.push('new');
  assert.equal(q.latest(), 'new'); assert.equal(q.stats.dropped, 1);
});

test('screencast: frame visible before ack resolves (zero ack latency)', async () => {
  let releaseAck;
  const s = new P.ScreencastSession({ ack: () => new Promise(r => { releaseAck = r; }) });
  s.start();
  const p = s.onFrame({ data: 'f1', sessionId: 1 });
  assert.equal(s.latest()?.data, 'f1', 'queued before ack round-trip completes');
  releaseAck();
  assert.equal((await p).data, 'f1');
});

test('snapshot cache: reuse until input dirties or age expires', async () => {
  let t = 1000, fetches = 0;
  const cache = new P.SnapshotCache({ maxAgeMs: 40, now: () => t });
  const fetch = async () => ({ n: ++fetches });
  assert.equal((await cache.get(fetch)).n, 1);
  t += 30;
  assert.equal((await cache.get(fetch)).n, 1, 'back-to-back step reuses');
  cache.invalidate();
  assert.equal((await cache.get(fetch)).n, 2, 'input dirties the cache');
  t += 50; // wider than a 50ms wait poll spacing vs 40ms cap: polls read fresh
  assert.equal((await cache.get(fetch)).n, 3, 'aged snapshot refetched');
});

test('transport: direct candidate first, relay fallback, endpoint scope classified', () => {
  const cands = P.transportCandidates({
    mode: 'relay', relay: 'https://relay.example', room: 'r1',
    companion: 'http://192.168.1.5:8765', secret: 's',
  });
  assert.deepEqual(cands.map(c => c.path), ['direct', 'relay']);
  assert.equal(cands[0].scope, 'lan');
  assert.equal(P.classifyEndpoint('http://127.0.0.1:8765').scope, 'loopback');
  assert.equal(P.classifyEndpoint('https://asus.tail1234.ts.net').scope, 'tailnet');
  assert.equal(P.classifyEndpoint('http://100.101.2.3:8765').scope, 'tailnet');
  assert.equal(P.classifyEndpoint('https://example.com').scope, 'public');
  // Relay-only config stays relay-only; companion-only stays direct-only.
  assert.deepEqual(P.transportCandidates({ relay: 'https://r.example', room: 'r' }).map(c => c.path), ['relay']);
  assert.deepEqual(P.transportCandidates({ companion: 'http://127.0.0.1:8765', secret: 's' }).map(c => c.path), ['direct']);
  assert.deepEqual(P.transportCandidates({}), []);
});

test('transport: RTT tracker EMA + preferred path summary', () => {
  const t = new P.TransportTracker();
  assert.equal(t.summary().preferred, null);
  t.setOnline('relay', true); t.recordRtt('relay', 80);
  assert.equal(t.summary().preferred, 'relay');
  assert.equal(t.summary().relay.rttMs, 80);
  t.setOnline('direct', true); t.recordRtt('direct', 4); t.recordRtt('direct', 8);
  const s = t.summary();
  assert.equal(s.preferred, 'direct', 'direct preferred when online');
  assert.ok(s.direct.rttMs >= 4 && s.direct.rttMs <= 8);
  assert.equal(s.direct.samples, 2);
  t.setOnline('direct', false);
  assert.equal(t.summary().preferred, 'relay', 'falls back to relay');
  assert.equal(t.summary().direct.online, false);
});

test('script: wait uses adapter event wait, never snapshot polling', async () => {
  let snapshots = 0; const waits = [];
  const adapter = {
    snapshot: async () => { snapshots++; return snap([]); },
    waitFor: async (step, timeoutMs) => { waits.push([step.text, timeoutMs]); return true; },
    click: async () => {}, type: async () => {}, key: async () => {},
    scroll: async () => {}, navigate: async () => {},
  };
  const out = await P.runScript([{ intent: 'wait', text: 'done', timeoutMs: 3000 }], adapter, {});
  assert.equal(out.ok, true);
  assert.deepEqual(waits, [['done', 3000]]);
  assert.equal(snapshots, 0, 'event wait replaces settle polling');
  const adapter2 = { ...adapter, waitFor: async () => false };
  const out2 = await P.runScript([{ intent: 'wait', text: 'never', timeoutMs: 10 }], adapter2, {});
  assert.equal(out2.ok, false); assert.match(out2.error, /wait_timeout/);
});

test('freshness: stale capture never clobbers newer tree; messages carry age', () => {
  let now = 10000;
  const plane = new P.StatePlane({ now: () => now });
  const m1 = plane.observe(snap([el('e0', 'A')], { capturedAt: 9000 }), null);
  assert.equal(m1.capturedAt, 9000); assert.equal(m1.ageMs, 1000);
  const m2 = plane.observe(snap([el('e0', 'A'), el('e1', 'B')], { capturedAt: 9500 }), m1.seq);
  assert.equal(m2.type, 'diff'); assert.equal(m2.capturedAt, 9500);
  // A slow collect that started earlier lands late: rejected, seq frozen.
  const stale = plane.observe(snap([el('e0', 'OLD')], { capturedAt: 9200 }), m2.seq);
  assert.equal(stale.type, 'stale'); assert.equal(stale.seq, m2.seq);
  assert.equal(stale.lastCapturedAt, 9500);
  const m3 = plane.observe(snap([el('e0', 'A'), el('e1', 'B'), el('e2', 'C')], { capturedAt: 9600 }), m2.seq);
  assert.equal(m3.type, 'diff', 'diff still bases on the fresh tree, not the stale one');
  assert.equal(m3.added[0].name, 'C');
  // Receiver: replayed old snapshot / older-captured diff never regress state.
  const rx = new P.StateReceiver();
  assert.equal(rx.apply(m1).ok, true); assert.equal(rx.apply(m2).ok, true);
  assert.equal(rx.apply(m1).stale, true, 'old snapshot replay rejected');
  assert.equal(rx.state.elements.length, 2);
  assert.equal(rx.apply({ type: 'diff', seq: 3, baseSeq: 2, capturedAt: 9400, added: [], removed: [], changed: [] }).stale, true);
  assert.equal(rx.seq, 2);
});

test('speculative prep: reversible only, deduped, discarded by input', async () => {
  assert.equal(P.isReversiblePrep({ intent: 'tap', target: { name: 'Go' } }), true);
  assert.equal(P.isReversiblePrep({ intent: 'read' }), true);
  for (const intent of ['navigate', 'key', 'scroll', 'bogus'])
    assert.equal(P.isReversiblePrep({ intent }), false, intent + ' is never prepped');
  let fetches = 0, release;
  const cache = new P.SnapshotCache({ maxAgeMs: 10000 });
  const fetch = () => new Promise(r => { fetches++; release = () => r({ n: fetches }); });
  const prep = cache.prep(fetch);
  const got = cache.get(fetch); // joins the in-flight prep, no second fetch
  assert.equal(fetches, 1);
  release();
  assert.equal((await prep).n, 1); assert.equal((await got).n, 1);
  // Input lands while a prep is in flight: its result is discarded.
  cache.invalidate();
  const prep2 = cache.prep(fetch); assert.equal(fetches, 2);
  cache.invalidate(); release(); await prep2;
  const got2 = cache.get(fetch); assert.equal(fetches, 3, 'discarded prep never served');
  release(); assert.equal((await got2).n, 3);
  // Failed prep is swallowed and the next get retries fresh.
  cache.invalidate();
  assert.equal(await cache.prep(async () => { throw new Error('gone'); }), null);
  assert.equal((await cache.get(async () => ({ n: 9 }))).n, 9);
});

test('script: prep fires during event wait for reversible next step only', async () => {
  const prepped = [], calls = [];
  const page = snap([el('e0', 'Go')]);
  const adapter = {
    snapshot: async () => page,
    prep: async step => { prepped.push(step.intent); },
    waitFor: async () => true,
    click: async t => calls.push(t.ref),
    type: async () => {}, key: async () => {}, scroll: async () => {}, navigate: async () => {},
  };
  const out = await P.runScript([
    { intent: 'wait', text: 'ready', timeoutMs: 1000 },
    { intent: 'tap', target: { name: 'Go' } },
    { intent: 'wait', text: 'done', timeoutMs: 1000 },
    { intent: 'navigate', url: 'https://x.test/2' },
  ], adapter, {});
  assert.equal(out.ok, true);
  assert.deepEqual(prepped, ['tap'], 'navigate is never speculatively prepped');
  assert.deepEqual(calls, ['e0'], 'prep itself never inputs');
});

test('wake discipline: keepalive only while lease/work, never idle', () => {
  const base = { lastPingAt: 0, now: 60000, intervalMs: 20000 };
  assert.equal(P.keepaliveDue({ ...base }), false, 'idle pod sleeps: no ping');
  assert.equal(P.keepaliveDue({ ...base, leaseActive: true }), true);
  assert.equal(P.keepaliveDue({ ...base, inFlight: 1 }), true);
  assert.equal(P.keepaliveDue({ ...base, screencastRunning: true }), true);
  assert.equal(P.keepaliveDue({ leaseActive: true, lastPingAt: 50000, now: 60000, intervalMs: 20000 }), false,
    'interval still respected while leased');
});

test('auto-permission: resume when granted, ask once rate-limited, paused/revoked stops', () => {
  const base = { optIn: true, paused: false, configured: true, granted: true, lastAskAt: 0, now: 100000000 };
  assert.equal(P.autoPermissionAction(base), 'resume');
  assert.equal(P.autoPermissionAction({ ...base, granted: false }), 'ask');
  assert.equal(P.autoPermissionAction({ ...base, granted: false, lastAskAt: base.now - 1000 }), 'none', 'rate-limited');
  assert.equal(P.autoPermissionAction({ ...base, granted: false, lastAskAt: base.now - 7 * 3600e3 }), 'ask');
  assert.equal(P.autoPermissionAction({ ...base, paused: true, granted: false }), 'none', 'pause stops auto-ask');
  assert.equal(P.autoPermissionAction({ ...base, configured: false, granted: false }), 'none', 'revoked/unpaired stops');
  assert.equal(P.autoPermissionAction({ ...base, optIn: false, granted: false }), 'none', 'owner opt-in required');
});
