# PodLink — BrowserPod realtime adapter

BrowserPod slice of the shared pod protocol: live frames for human eyes,
semantic tree diffs for agent eyes, one local script runner, one lease,
one cursor. Legacy `browser_*` tools are unchanged; PodLink tools are
additive. Core: `extension/podlink.js` (pure, dependency-free, unit-tested
in `test/podlink.test.mjs`).

## Four planes, never mixed

| Plane | Tool | Semantics |
|---|---|---|
| Video | `browser_screencast` `start\|stop\|frame\|status` | CDP `Page.startScreencast` JPEG frames. Every frame acked immediately (`Page.screencastFrameAck`) or CDP stalls; bounded queue (2), drop-old, latest-wins. `frame` returns the newest JPEG only — stale frames are dropped, never queued behind RPC. Static page = zero frames = zero cost. Firefox: no debugger API, named error, use `browser_screenshot`. |
| State | `browser_observe` | DOM semantic tree + CDP AX tree (`Accessibility.getFullAXTree`, capped 300). First call = snapshot with `seq`; pass `sinceSeq` back for a diff (`added`/`removed`/`changed`, semantic keys that survive ref renumbering). Stale/missing `sinceSeq` or oversized diff = resync snapshot. Every message carries `capturedAt` (collect start) + `ageMs`; a capture older than the last emitted tree returns `type:"stale"` without advancing `seq` or clobbering the fresh tree, and the receiver rejects replayed snapshots / older-captured diffs. Password values redacted at source. |
| Control | `browser_run` | One local script of semantic intents under the lease, executed in the extension: `tap`/`type`/`key`/`scroll`/`navigate`/`wait`/`assert`/`read`. Target = `{ref}` or `{name,role,tag,type}` (uniqueness enforced) or `{x,y}` documented fallback. Waits are event-driven (MutationObserver/CDP/tab events), never sleeps or snapshot polling. Divergence (missing/ambiguous target, wait timeout, lease loss) stops the script and returns `failedStep` + context — never blind-retries. Speculative prep overlaps event waits for the next step only when reversible (snapshot/target resolution for tap/type/read/wait/assert; navigate/key/scroll are never prepped), is deduped with the real snapshot fetch, and is discarded if input lands mid-prep — prep itself never inputs. Result carries the final observe diff. Typed text never echoed (length only). |
| Presence | `browser_interrupt` + cursor/lease in observe/run results | Single-driver lease with heartbeat + expiry; cursor (position + intent) shown as the agent overlay during `browser_run`. Interrupt revokes the lease (a running script halts before its next input), stops screencast, hides overlay. Owner Pause does the same. |

## Example: one model turn for a whole flow

```jsonc
// browser_observe {}                      -> {type:"snapshot", seq:1, elements:[...]}
// browser_run {sinceSeq:1, steps:[
//   {"intent":"type","target":{"name":"Search"},"text":"cats","submit":true},
//   {"intent":"wait","text":"results","timeoutMs":5000},
//   {"intent":"read"}]}
//   -> {ok:true, results:[...], observe:{type:"diff", seq:2, baseSeq:1, ...}}
// browser_observe {sinceSeq:2}            -> next diff only
```

## Transport: direct persistent first, relay fallback

The extension cannot listen, so both paths are persistent outbound
WebSockets held simultaneously when configured: **direct** to the owner's
companion (`/bridge/ws`, loopback/LAN/tailnet, preferred — no relay hop)
and **relay** to the owner's Cloudflare Worker (fallback). Keepalive
ping/pong every 20s per link measures RTT **only while a lease,
command, or screencast is live** (wake discipline: idle sends no
keepalive and the MV3 worker sleeps; connect/auth still sends one RTT
ping, and the 1-minute alarm reconnects a dropped socket). While live,
no pong in 55s closes and reconnects with backoff. Tradeoff, named:
the first command after a long idle may wait for that alarm reconnect
(<=1 min) instead of finding a warm socket. `browser_status`, `/health`, observe and run
results report `transport: {preferred: direct|relay, direct:{online,
rttMs}, relay:{online,rttMs}, wake:{keepalive:"lease-only",active,inFlight}}`. Commands serialize across links (single
driver); `browser_interrupt` bypasses the queue. Long-poll remains only
for older extensions. Semantic targets resolve first; raw `{x,y}` is the
documented coordinate fallback (`via: semantic|coordinate` on click).

## Latency (measured 2027-01-01, `npm run bench:podlink`)

Pure pod-side compute is noise: 300-node diff ~0.6ms, 10-step script
runner overhead ~0.05ms, diff payload 917B vs 50KB snapshot. The real
pauses were serial round-trips, now pipelined: DOM+AX collect in
parallel (AX enabled once per tab), CDP mouse/key dispatched in order
without per-event awaits, presence overlay/badge never block input,
the per-step pause gate is an in-memory flag (no storage read per
step), screencast frames are queued before the ack round-trip, and a
wait/read snapshot is reused by the next step until an input dirties
it (40ms cap). Waits resolve on MutationObserver/CDP/tab events the
moment the condition lands — the 50ms settle-poll floor is deleted.
Simulated 10-step flow: 293ms -> 180ms at typical local costs
(exec 8ms/CDP 3ms), 762ms -> 440ms on a heavy page, before the
event-wait saving (avg 25ms per wait of poll quantization removed). One model turn covers the flow;
step-by-step driving pays a model turn per step instead.

## Limits, named

- Frames are latest-JPEG over the existing MCP RPC, not a WebRTC track
  yet; the ack/drop-old discipline is the part that must not change when
  a streaming transport lands.
- `browser_interrupt` during `browser_run` is concurrent on both
  persistent transports (it bypasses the command queue); only the legacy
  companion long-poll is serial, so there it lands after the script —
  owner Pause still revokes locally.
- AX nodes are read-only diff context (no refs/coords); input targets
  resolve against the DOM tree.
