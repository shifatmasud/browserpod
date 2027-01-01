// PodLink protocol core — BrowserPod adapter slice of the shared pod
// protocol (docs/PODLINK.md). Pure, dependency-free classic script: loaded
// by the extension service worker (importScripts / background.scripts) and
// by Node tests. Four planes, never mixed: video (screencast frames,
// drop-old), state (semantic tree diffs, seq + resync), control (intents /
// local scripts), presence (cursor + lease, latest-wins).
'use strict';
(function (root) {
  const PLANES = ['video', 'state', 'control', 'presence'];
  function envelope(plane, type, payload, seq) {
    if (!PLANES.includes(plane)) throw new Error('unknown plane ' + plane);
    return { podlink: 1, plane, type, seq: seq ?? null, at: Date.now(), payload };
  }

  // Bounded drop-old queue: slow consumer never stalls capture/input.
  class LatestQueue {
    constructor(capacity = 2) { this.capacity = Math.max(1, capacity); this.items = []; this.stats = { dropped: 0, pushed: 0 }; }
    push(v) {
      this.stats.pushed++;
      this.items.push(v);
      while (this.items.length > this.capacity) { this.items.shift(); this.stats.dropped++; }
      return v;
    }
    latest() { return this.items.length ? this.items[this.items.length - 1] : null; }
    drain() { const out = this.items; this.items = []; return out; }
    get size() { return this.items.length; }
  }

  // CDP Page.startScreencast: frames are pushed on repaint and the stream
  // stalls until each frame is acked (Page.screencastFrameAck). Queue
  // bounded drop-old first so the frame is visible with zero ack latency,
  // ack in the same tick unconditionally — even for frames we drop or
  // that arrive after stop. Ack errors never throw.
  class ScreencastSession {
    constructor({ capacity = 2, ack } = {}) {
      this.queue = new LatestQueue(capacity);
      this.ack = ack || (async () => {});
      this.seq = 0; this.running = false;
      this.stats = { frames: 0, ackErrors: 0 };
    }
    start() { this.running = true; return this; }
    stop() { this.running = false; return this; }
    get dropped() { return this.queue.stats.dropped; }
    async onFrame(frame) {
      const seq = ++this.seq;
      // Queue first, ack in the same tick: the frame is visible to the
      // viewer immediately instead of after the ack round-trip, and the
      // ack still fires unconditionally so CDP never stalls. onFrame
      // still resolves only after the ack settles (errors counted).
      let queued = null;
      if (this.running) {
        this.stats.frames++;
        queued = this.queue.push({
          seq, data: frame.data, sessionId: frame.sessionId,
          metadata: frame.metadata || null, at: Date.now(),
        });
        this.stats.dropped = this.queue.stats.dropped;
      }
      try { await this.ack(frame.sessionId); } catch { this.stats.ackErrors++; }
      return queued;
    }
    latest() { return this.queue.latest(); }
    summary() {
      return { running: this.running, seq: this.seq, queued: this.queue.size,
        frames: this.stats.frames, dropped: this.queue.stats.dropped, ackErrors: this.stats.ackErrors };
    }
  }

  // --- State plane: DOM/AX semantic tree, snapshot once then diffs -------
  // Identity is semantic (source+tag+role+type+name+occurrence), never the
  // snapshot ref index: refs renumber when siblings come/go, keys must not.
  function nodeKey(n, occurrence) {
    if (n.key) return n.key;
    return [n.source || 'dom', n.tag || '', n.role || '', n.type || '', n.name || '', occurrence].join('|');
  }
  function normalizeNodes(elements) {
    const seen = new Map(); const out = [];
    for (const raw of elements || []) {
      const n = { ...raw };
      if (n.type === 'password') { n.name = ''; delete n.value; n.redacted = true; }
      const base = nodeKey(n, 0);
      const occ = seen.get(base) || 0; seen.set(base, occ + 1);
      n.key = nodeKey(n, occ);
      out.push(n);
    }
    return out;
  }
  function normalizeSnapshot(s) {
    return { url: s.url || '', title: s.title || '', text: s.text || '',
      elements: normalizeNodes(s.elements) };
  }
  const DIFF_FIELDS = ['ref', 'tag', 'role', 'type', 'name', 'x', 'y', 'disabled', 'focused', 'checked'];
  function diffSnapshots(prev, next) {
    const before = new Map(prev.elements.map(n => [n.key, n]));
    const after = new Map(next.elements.map(n => [n.key, n]));
    const added = [], removed = [], changed = [];
    for (const [k, n] of after) {
      const old = before.get(k);
      if (!old) { added.push(n); continue; }
      const fields = {};
      for (const f of DIFF_FIELDS) if (old[f] !== n[f] && n[f] !== undefined) fields[f] = n[f];
      // ref renumber alone is not a semantic change.
      if (Object.keys(fields).length && !(Object.keys(fields).length === 1 && 'ref' in fields))
        changed.push({ key: k, ref: n.ref, fields });
    }
    for (const [k, n] of before) if (!after.has(k)) removed.push({ key: k, ref: n.ref, name: n.name, node: n });
    // Rename pass: a node whose label changed has a new semantic key, but
    // same ref+tag+role+type means it is the same node changed, not a
    // remove+add pair. Pair those up (receiver rekeys via newKey).
    for (let i = added.length - 1; i >= 0; i--) {
      const n = added[i];
      const j = removed.findIndex(r => r.ref === n.ref && r.node.tag === n.tag &&
        (r.node.role || '') === (n.role || '') && (r.node.type || '') === (n.type || ''));
      if (j < 0) continue;
      const old = removed[j].node; removed.splice(j, 1); added.splice(i, 1);
      const fields = {};
      for (const f of DIFF_FIELDS) if (old[f] !== n[f] && n[f] !== undefined) fields[f] = n[f];
      changed.push({ key: old.key, newKey: n.key, ref: n.ref, fields });
    }
    for (const r of removed) delete r.node;
    const meta = {};
    if (prev.url !== next.url) meta.url = next.url;
    if (prev.title !== next.title) meta.title = next.title;
    if (prev.text !== next.text) meta.text = next.text;
    return { added, removed, changed, ...meta };
  }

  // Sender: monotonic seq, diff vs last sent; oversized diff (bulk
  // invalidate) degrades to a resync snapshot instead of a mega-diff.
  class StatePlane {
    constructor({ maxDiffNodes = 120 } = {}) {
      this.maxDiffNodes = maxDiffNodes; this.seq = 0; this.last = null;
    }
    emit(snapshot) {
      const next = normalizeSnapshot(snapshot);
      const seq = ++this.seq;
      if (!this.last) { this.last = next; return { type: 'snapshot', seq, resync: false, ...next }; }
      const d = diffSnapshots(this.last, next);
      const size = d.added.length + d.removed.length + d.changed.length;
      this.last = next;
      if (size > this.maxDiffNodes)
        return { type: 'snapshot', seq, resync: true, reason: 'diff_overflow', ...next };
      return { type: 'diff', seq, baseSeq: seq - 1, ...d };
    }
    // Caller-driven observe: diff only when caller proves it holds the
    // current seq; otherwise a resync snapshot (never diff into the void).
    observe(snapshot, sinceSeq) {
      if (sinceSeq === null || sinceSeq === undefined || sinceSeq !== this.seq || !this.last) {
        const next = normalizeSnapshot(snapshot);
        this.last = next;
        return { type: 'snapshot', seq: ++this.seq, resync: sinceSeq != null, ...next };
      }
      return this.emit(snapshot);
    }
    snapshotMessage(reason) {
      const seq = ++this.seq;
      return { type: 'snapshot', seq, resync: true, reason: reason || 'requested',
        ...(this.last || { url: '', title: '', text: '', elements: [] }) };
    }
  }

  // Receiver: applies snapshot/diff in seq order; any gap => resync request,
  // state untouched (never guess across a gap).
  class StateReceiver {
    constructor() { this.seq = 0; this.state = null; }
    apply(msg) {
      if (msg.type === 'snapshot') {
        this.seq = msg.seq;
        this.state = { url: msg.url, title: msg.title, text: msg.text, elements: msg.elements || [] };
        return { ok: true, seq: this.seq };
      }
      if (msg.type !== 'diff' || !this.state || msg.seq !== this.seq + 1 || msg.baseSeq !== this.seq)
        return { ok: false, resync: true, expectedSeq: this.seq + 1, gotSeq: msg.seq };
      const byKey = new Map(this.state.elements.map(n => [n.key, n]));
      for (const r of msg.removed || []) byKey.delete(r.key);
      for (const n of msg.added || []) byKey.set(n.key, n);
      for (const c of msg.changed || []) {
        const n = byKey.get(c.key); if (!n) continue;
        Object.assign(n, c.fields);
        if (c.newKey && c.newKey !== c.key) { byKey.delete(c.key); n.key = c.newKey; byKey.set(c.newKey, n); }
      }
      this.state = { url: msg.url ?? this.state.url, title: msg.title ?? this.state.title,
        text: msg.text ?? this.state.text, elements: [...byKey.values()] };
      this.seq = msg.seq;
      return { ok: true, seq: this.seq };
    }
  }

  // --- Presence plane: one lease (single driver) + cursor ----------------
  class Lease {
    constructor({ now = () => Date.now(), ttlMs = 15000 } = {}) {
      this.now = now; this.ttlMs = ttlMs; this.holder = null; this.cursor = null;
    }
    current() {
      if (this.holder && this.now() >= this.holder.expiresAt) { this.holder = null; this.cursor = null; }
      return this.holder;
    }
    acquire(owner, ttlMs) {
      const cur = this.current();
      if (cur && cur.owner !== owner) return { ok: false, owner: cur.owner, expiresAt: cur.expiresAt };
      this.holder = { owner, since: cur?.since ?? this.now(), expiresAt: this.now() + (ttlMs || this.ttlMs) };
      return { ok: true, owner, expiresAt: this.holder.expiresAt };
    }
    heartbeat(owner) { return this.acquire(owner); }
    release(owner) {
      if (this.current()?.owner === owner) { this.holder = null; this.cursor = null; return true; }
      return false;
    }
    // Owner kill switch: instant, unconditional, cursor gone with it.
    revoke(by) { const was = this.current()?.owner || null; this.holder = null; this.cursor = null;
      return { revoked: was, by: by || 'owner' }; }
    assertDriver(owner) {
      const cur = this.current();
      if (!cur) throw new Error('lease_lost: no active lease (revoked or expired)');
      if (owner && cur.owner !== owner) throw new Error('lease_held_by_other: ' + cur.owner);
      return cur;
    }
    setCursor(owner, point) {
      this.assertDriver(owner);
      const x = Number(point?.x), y = Number(point?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('cursor_point_invalid');
      this.cursor = { x, y, intent: String(point.intent || '').slice(0, 120), owner, at: this.now() };
      return this.cursor;
    }
    summary() { const cur = this.current();
      return { owner: cur?.owner || null, expiresAt: cur?.expiresAt || null, cursor: this.cursor }; }
  }

  // Speculative snapshot reuse inside one local script: a snapshot taken
  // for a wait/read stays valid for the next step's target resolution
  // until an input lands (input dirties it) or it ages past maxAgeMs.
  // Wait polls are spaced wider than maxAgeMs, so polling always reads
  // fresh; only back-to-back steps reuse. Saves one full DOM snapshot
  // per wait/read -> tap/type/read chain.
  class SnapshotCache {
    constructor({ maxAgeMs = 40, now = () => Date.now() } = {}) {
      this.maxAgeMs = maxAgeMs; this.now = now; this.snap = null; this.at = 0; this.dirty = true;
    }
    async get(fetch) {
      if (!this.dirty && this.snap && this.now() - this.at <= this.maxAgeMs) return this.snap;
      this.snap = await fetch(); this.at = this.now(); this.dirty = false;
      return this.snap;
    }
    invalidate() { this.dirty = true; }
  }

  // --- Control plane: semantic intents + local script runner -------------
  // Target = {ref} or semantic {name?, role?, tag?, type?}; resolved at
  // execution time against a fresh snapshot, uniqueness enforced. Raw
  // coordinates are the documented fallback only ({x,y}).
  function resolveTarget(snapshot, target) {
    if (!target) throw new Error('target_required');
    if (Number.isFinite(target.x) && Number.isFinite(target.y) && !target.ref && !target.name)
      return { x: target.x, y: target.y, ref: null, coordinateFallback: true };
    const els = snapshot.elements || [];
    let matches;
    if (target.ref) matches = els.filter(e => e.ref === target.ref);
    else matches = els.filter(e =>
      (target.name === undefined || (e.name || '').toLowerCase().includes(String(target.name).toLowerCase())) &&
      (target.role === undefined || e.role === target.role) &&
      (target.tag === undefined || e.tag === target.tag) &&
      (target.type === undefined || e.type === target.type));
    if (!matches.length) throw new Error('target_not_found: ' + JSON.stringify(target));
    if (matches.length > 1)
      throw new Error('target_ambiguous: ' + matches.length + ' matches for ' + JSON.stringify(target));
    return matches[0];
  }
  function conditionMet(snapshot, step) {
    if (step.text !== undefined) return (snapshot.text || '').includes(step.text);
    if (step.urlIncludes !== undefined) return (snapshot.url || '').includes(step.urlIncludes);
    if (step.target !== undefined) { try { resolveTarget(snapshot, step.target); return true; } catch { return false; } }
    return true;
  }

  // Runs a whole plan on the pod: perception->decision->input->verify stays
  // local, only the result crosses the network. Divergence (missing/
  // ambiguous target, wait timeout, lease loss) stops the script and
  // returns context — never blind-retries consequential input. Lease is
  // re-checked before every input step, so revoke halts mid-script.
  async function runScript(steps, adapter, opts = {}) {
    const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const now = opts.now || (() => Date.now());
    const pollMs = opts.pollMs ?? 50;
    const results = [];
    if (!Array.isArray(steps) || !steps.length) return { ok: false, error: 'steps_required', results };
    if (steps.length > 100) return { ok: false, error: 'steps_too_many: max 100', results };
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i] || {};
      try {
        const isInput = ['tap', 'click', 'type', 'key', 'scroll', 'navigate'].includes(step.intent);
        if (isInput && opts.lease) { opts.lease.assertDriver(opts.owner); opts.lease.heartbeat(opts.owner); }
        if (opts.beforeStep) await opts.beforeStep(step, i);
        switch (step.intent) {
          case 'tap': case 'click': {
            const t = resolveTarget(await adapter.snapshot(), step.target);
            if (opts.onCursor && Number.isFinite(t.x)) opts.onCursor({ x: t.x, y: t.y, intent: 'tap ' + (t.name || t.ref || '') });
            await adapter.click(t);
            results.push({ intent: step.intent, ref: t.ref || null, name: t.name || null });
            break;
          }
          case 'type': {
            const t = step.target ? resolveTarget(await adapter.snapshot(), step.target) : null;
            if (opts.onCursor && t && Number.isFinite(t.x)) opts.onCursor({ x: t.x, y: t.y, intent: 'type' });
            await adapter.type(t, String(step.text ?? ''), !!step.submit);
            results.push({ intent: 'type', ref: t?.ref || null, typedLength: String(step.text ?? '').length });
            break;
          }
          case 'key': await adapter.key(step.key); results.push({ intent: 'key', key: step.key }); break;
          case 'scroll': await adapter.scroll(step.dy ?? 600, step.target || null);
            results.push({ intent: 'scroll', dy: step.dy ?? 600 }); break;
          case 'navigate': await adapter.navigate(step.url);
            results.push({ intent: 'navigate', url: step.url }); break;
          case 'wait': case 'assert': {
            const deadline = now() + (step.timeoutMs ?? (step.intent === 'assert' ? 0 : 5000));
            for (;;) {
              const snap = await adapter.snapshot();
              if (conditionMet(snap, step)) { results.push({ intent: step.intent, found: true }); break; }
              if (now() >= deadline)
                throw new Error((step.intent === 'assert' ? 'assert_failed' : 'wait_timeout') +
                  ': ' + JSON.stringify({ text: step.text, urlIncludes: step.urlIncludes, target: step.target }));
              await sleep(pollMs);
            }
            break;
          }
          case 'read': {
            const snap = await adapter.snapshot();
            results.push({ intent: 'read', url: snap.url, title: snap.title,
              text: String(snap.text || '').slice(0, 2000), elements: (snap.elements || []).length });
            break;
          }
          default: throw new Error('unknown_intent: ' + step.intent);
        }
      } catch (e) {
        let context = null;
        try { const s = await adapter.snapshot();
          context = { url: s.url, title: s.title, elements: (s.elements || []).length }; } catch {}
        return { ok: false, failedStep: i, intent: step.intent || null,
          error: String(e.message || e), results, context };
      }
    }
    return { ok: true, results };
  }

  root.PodLink = { PLANES, envelope, LatestQueue, ScreencastSession, SnapshotCache, StatePlane,
    StateReceiver, Lease, resolveTarget, conditionMet, runScript,
    normalizeSnapshot, diffSnapshots };
})(typeof globalThis !== 'undefined' ? globalThis : this);
