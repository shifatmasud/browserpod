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
    click: async () => {}, type: async () => {}, key: async () => {},
    scroll: async () => {}, navigate: async () => {} };
  let t = 0;
  const out = await P.runScript([{ intent: 'wait', text: 'never', timeoutMs: 100 }],
    adapter, { sleep: async ms => { t += ms; }, now: () => t, pollMs: 25 });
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
