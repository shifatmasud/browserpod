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
      capturedAt: Number.isFinite(s.capturedAt) ? s.capturedAt : null,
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
    constructor({ maxDiffNodes = 120, now = () => Date.now() } = {}) {
      this.maxDiffNodes = maxDiffNodes; this.now = now;
      this.seq = 0; this.last = null; this.lastCapturedAt = null;
    }
    // Freshness gate: a collect that started before the last emitted
    // capture (slow DOM/AX race) must never clobber the fresher tree.
    // Stale captures return type:'stale', seq does not advance, and the
    // next diff still bases on the fresh tree. Unstamped snapshots are
    // stamped at emit (capturedAt = now), so legacy callers stay fresh.
    stamp(snapshot) {
      const next = normalizeSnapshot(snapshot);
      if (next.capturedAt === null) next.capturedAt = this.now();
      return next;
    }
    stale(next) {
      return this.lastCapturedAt !== null && next.capturedAt < this.lastCapturedAt
        ? { type: 'stale', seq: this.seq, capturedAt: next.capturedAt,
            lastCapturedAt: this.lastCapturedAt,
            ageMs: Math.max(0, this.now() - next.capturedAt) }
        : null;
    }
    emit(snapshot) {
      const next = this.stamp(snapshot);
      const stale = this.stale(next); if (stale) return stale;
      const seq = ++this.seq;
      const fresh = { capturedAt: next.capturedAt,
        ageMs: Math.max(0, this.now() - next.capturedAt) };
      this.lastCapturedAt = next.capturedAt;
      if (!this.last) { this.last = next; return { type: 'snapshot', seq, resync: false, ...next, ...fresh }; }
      const d = diffSnapshots(this.last, next);
      const size = d.added.length + d.removed.length + d.changed.length;
      this.last = next;
      if (size > this.maxDiffNodes)
        return { type: 'snapshot', seq, resync: true, reason: 'diff_overflow', ...next, ...fresh };
      return { type: 'diff', seq, baseSeq: seq - 1, ...d, ...fresh };
    }
    // Caller-driven observe: diff only when caller proves it holds the
    // current seq; otherwise a resync snapshot (never diff into the void).
    observe(snapshot, sinceSeq) {
      if (sinceSeq === null || sinceSeq === undefined || sinceSeq !== this.seq || !this.last) {
        const next = this.stamp(snapshot);
        const stale = this.stale(next); if (stale) return stale;
        this.last = next; this.lastCapturedAt = next.capturedAt;
        return { type: 'snapshot', seq: ++this.seq, resync: sinceSeq != null, ...next,
          ageMs: Math.max(0, this.now() - next.capturedAt) };
      }
      return this.emit(snapshot);
    }
    snapshotMessage(reason) {
      const seq = ++this.seq;
      return { type: 'snapshot', seq, resync: true, reason: reason || 'requested',
        capturedAt: this.lastCapturedAt,
        ...(this.last || { url: '', title: '', text: '', elements: [] }) };
    }
  }

  // Receiver: applies snapshot/diff in seq order; any gap => resync request,
  // state untouched (never guess across a gap).
  class StateReceiver {
    constructor() { this.seq = 0; this.state = null; this.capturedAt = null; }
    apply(msg) {
      // Freshness: a replayed older snapshot or an older-captured diff
      // never regresses applied state.
      if (this.state && msg.type === 'snapshot' && msg.seq <= this.seq)
        return { ok: false, stale: true, seq: this.seq, gotSeq: msg.seq };
      if (this.capturedAt !== null && Number.isFinite(msg.capturedAt) &&
          msg.capturedAt < this.capturedAt)
        return { ok: false, stale: true, seq: this.seq, capturedAt: msg.capturedAt,
          lastCapturedAt: this.capturedAt };
      if (msg.type === 'snapshot') {
        this.seq = msg.seq;
        if (Number.isFinite(msg.capturedAt)) this.capturedAt = msg.capturedAt;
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
      if (Number.isFinite(msg.capturedAt)) this.capturedAt = msg.capturedAt;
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
  // for a read stays valid for the next step's target resolution until an
  // input lands (input dirties it) or it ages past maxAgeMs. Waits are
  // event-driven (MutationObserver/CDP in the adapter), never snapshot
  // polling, so no settle floor is paid. Saves one full DOM snapshot
  // per read -> tap/type/read chain.
  // Speculative prep is reversible only: snapshot + target resolution
  // for a coming tap/type/read/wait/assert. navigate/key/scroll are
  // never prepped — prep must be discardable with zero page effect.
  const PREP_INTENTS = ['tap', 'click', 'type', 'read', 'wait', 'assert'];
  function isReversiblePrep(step) {
    return !!step && PREP_INTENTS.includes(step.intent);
  }
  class SnapshotCache {
    constructor({ maxAgeMs = 40, now = () => Date.now() } = {}) {
      this.maxAgeMs = maxAgeMs; this.now = now; this.snap = null; this.at = 0;
      this.dirty = true; this.inflight = null; this.gen = 0;
    }
    fresh() { return !this.dirty && this.snap && this.now() - this.at <= this.maxAgeMs; }
    // Start the fetch early (e.g. during an event wait); get() joins the
    // same in-flight fetch instead of paying a second snapshot. Errors
    // are swallowed (prep is speculation) and clear the slot so the
    // real get() retries fresh.
    prep(fetch) {
      if (this.fresh()) return Promise.resolve(this.snap);
      if (this.inflight) return this.inflight;
      const gen = this.gen;
      this.inflight = (async () => {
        try {
          const snap = await fetch();
          // Input landed mid-prep (invalidate bumped gen): discard.
          if (gen === this.gen) { this.snap = snap; this.at = this.now(); this.dirty = false; }
          return snap;
        } catch { return null; }
        finally { if (gen === this.gen) this.inflight = null; }
      })();
      return this.inflight;
    }
    async get(fetch) {
      if (this.fresh()) return this.snap;
      if (this.inflight) {
        const snap = await this.inflight;
        if (snap && this.fresh()) return this.snap;
        if (snap && !this.dirty && this.snap === snap) return snap;
      }
      const gen = this.gen;
      const snap = await fetch();
      if (gen === this.gen) { this.snap = snap; this.at = this.now(); this.dirty = false; }
      return snap;
    }
    invalidate() { this.dirty = true; this.gen++; this.inflight = null; }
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
            const timeoutMs = step.timeoutMs ?? (step.intent === 'assert' ? 0 : 5000);
            // Event wait only (MutationObserver / CDP / tab events in the
            // adapter): resolves the moment the condition lands. Settle
            // polling is deleted — an adapter without an event source
            // fails loud instead of silently paying a poll floor.
            if (!adapter.waitFor) throw new Error('wait_requires_event_source');
            // Speculative prep overlaps the event wait: snapshot/target
            // resolution for the next step only if reversible; the
            // input itself still fires later, under the lease check.
            const next = steps[i + 1];
            if (adapter.prep && isReversiblePrep(next))
              Promise.resolve().then(() => adapter.prep(next)).catch(() => {});
            const found = await adapter.waitFor(step, timeoutMs);
            if (!found)
              throw new Error((step.intent === 'assert' ? 'assert_failed' : 'wait_timeout') +
                ': ' + JSON.stringify({ text: step.text, urlIncludes: step.urlIncludes, target: step.target }));
            results.push({ intent: step.intent, found: true });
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


  // --- Transport plane: direct persistent first, relay fallback ---------
  // The extension cannot listen, so "direct" is one persistent outbound
  // WebSocket to the owner's companion (loopback/LAN/tailnet — no relay
  // hop); "relay" is the persistent outbound WSS to the owner's Cloudflare
  // Worker. Both links are held when both are configured: agents reach
  // the pod through whichever endpoint they paired with, direct is the
  // preferred path, relay is the fallback, and keepalive ping/pong on
  // each link measures RTT so slow is never a mystery.
  function classifyEndpoint(url) {
    let host = '';
    try { host = new URL(String(url || '')).hostname.toLowerCase(); } catch { return { scope: 'public', host: '' }; }
    if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return { scope: 'loopback', host };
    if (host.endsWith('.ts.net')) return { scope: 'tailnet', host };
    const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a === 100 && b >= 64 && b <= 127) return { scope: 'tailnet', host }; // CGNAT = Tailscale range
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 169 && b === 254)
        return { scope: 'lan', host };
    }
    if (host.endsWith('.local')) return { scope: 'lan', host };
    return { scope: 'public', host };
  }
  // Ordered link candidates from owner config. Direct needs the companion
  // URL + bridge secret; relay needs relay URL + room. Order is the
  // preference order, never an exclusive choice.
  function transportCandidates(cfg = {}) {
    const out = [];
    if (cfg.companion && cfg.secret)
      out.push({ path: 'direct', url: String(cfg.companion).replace(/\/+$/, ''),
        scope: classifyEndpoint(cfg.companion).scope });
    if (cfg.relay && cfg.room)
      out.push({ path: 'relay', url: String(cfg.relay).replace(/\/+$/, ''), scope: 'relay' });
    return out;
  }
  class TransportTracker {
    constructor({ now = () => Date.now() } = {}) {
      this.now = now;
      this.links = {
        direct: { online: false, rttMs: null, lastRttMs: null, samples: 0, since: null, lastSeenAt: null },
        relay: { online: false, rttMs: null, lastRttMs: null, samples: 0, since: null, lastSeenAt: null },
      };
    }
    setOnline(path, online) {
      const l = this.links[path]; if (!l) return;
      if (online && !l.online) l.since = this.now();
      if (!online) l.since = null;
      l.online = !!online;
      if (online) l.lastSeenAt = this.now();
    }
    recordRtt(path, ms) {
      const l = this.links[path];
      if (!l || !Number.isFinite(ms) || ms < 0) return;
      l.lastRttMs = Math.round(ms);
      l.rttMs = l.rttMs === null ? Math.round(ms) : Math.round(l.rttMs * 0.7 + ms * 0.3);
      l.samples++; l.lastSeenAt = this.now(); l.online = true;
      if (!l.since) l.since = this.now();
    }
    summary() {
      const view = l => ({ online: l.online, rttMs: l.rttMs, lastRttMs: l.lastRttMs,
        samples: l.samples, since: l.since, lastSeenAt: l.lastSeenAt });
      const preferred = this.links.direct.online ? 'direct'
        : this.links.relay.online ? 'relay' : null;
      return { preferred, path: preferred,
        direct: view(this.links.direct), relay: view(this.links.relay) };
    }
  }

  // Wake discipline: keepalive pings only while a lease is held, a
  // command is in flight, or a screencast runs. Idle, the worker sleeps
  // (no 20s ping churn keeping it awake); the 1-minute alarm reconnects
  // a dropped socket, and the next connect/auth sends one RTT ping.
  function keepaliveDue({ leaseActive = false, inFlight = 0, screencastRunning = false,
      lastPingAt = 0, now = Date.now(), intervalMs = 20000 } = {}) {
    if (!leaseActive && !inFlight && !screencastRunning) return false;
    return now - lastPingAt >= intervalMs;
  }

  // Auto-permission (owner opt-in only): Chrome grants required manifest
  // permissions at install and keeps them across update/restart; a new
  // permission in an update disables the extension until the owner
  // accepts, and permissions.request needs a user gesture, so a service
  // worker can never re-grant silently. What it can do: resume links
  // when granted, and rate-limited auto-ask (open the options page for
  // the owner's one click) when a grant went missing. Paused or
  // unpaired/revoked stops both.
  function autoPermissionAction({ optIn = false, paused = false, configured = false,
      granted = false, lastAskAt = 0, now = Date.now(), askEveryMs = 6 * 3600e3 } = {}) {
    if (!optIn || paused || !configured) return 'none';
    if (granted) return 'resume';
    return now - lastAskAt >= askEveryMs ? 'ask' : 'none';
  }

  root.PodLink = { PLANES, envelope, LatestQueue, ScreencastSession, SnapshotCache, StatePlane,
    StateReceiver, Lease, resolveTarget, conditionMet, runScript, isReversiblePrep, keepaliveDue,
    autoPermissionAction,
    normalizeSnapshot, diffSnapshots, classifyEndpoint, transportCandidates, TransportTracker };
})(typeof globalThis !== 'undefined' ? globalThis : this);
