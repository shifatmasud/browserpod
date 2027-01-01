# BrowserPod — your real Chrome, driven by your paired AI agent over MCP

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/shifatmasud/browserpod)

**Purpose:** Most people do not run a flagship agent cloud. They run one real Chrome,
logged into their real life, on a modest machine. BrowserPod lets an AI agent they
paired — and can pause or revoke in one click — control that browser fully over MCP — by default through a relay Worker
on their own Cloudflare account — with honest limits upfront.

Sibling of [WinPod](https://github.com/shifatmasud/winpod) (Windows PC) and
[DroidPod](https://github.com/HyunSeob/droidpod) (Android phone): same trust model —
owner pairing code, scopes, pause kill switch, revoke, activity log, typed text
never recorded.

## Architecture — extension + your own Worker (default)

A Chrome extension **cannot listen on an HTTPS port**. So BrowserPod's
default path is the extension plus a tiny relay Worker running on **your**
Cloudflare account (free plan, your quota). No companion app to run, no
Tailscale, no third-party server. A local companion remains **optional**
for people who prefer everything on one machine (see below).

```
AI agent ──POST /mcp (Bearer)──▶ companion (direct, preferred) ──WS──▶ extension ──▶ your browser
AI agent ──POST /mcp (Bearer)──▶ your Worker relay (fallback) ──WSS──▶ extension
                                  (Durable Object per device, WS hibernation)
```

Transport is direct-first: when a companion is configured, the extension
holds ONE persistent WebSocket straight to it (loopback/LAN/tailnet, no
relay hop); the relay WSS stays up as fallback when both are configured.
Both links keepalive ping/pong every 20s and report `direct|relay` + RTT
in `browser_status`/`/health`, so slow is never a mystery. Waits are
event-driven (MutationObserver/CDP/tab events) — no settle polling.

![flow](docs/flow.png)

## Setup

### 1. Deploy your relay — one tap, your quota

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/shifatmasud/browserpod)

Cloudflare clones this repo into your account and provisions the Worker +
Durable Object from `wrangler.toml` (including `workers_dev = true` and
`new_sqlite_classes` for the free plan). Copy your relay URL:
`https://browserpod-relay.<your-subdomain>.workers.dev`
Verify the deploy responds before connecting the extension:

```sh
curl -i https://browserpod-relay.<your-subdomain>.workers.dev/health
# HTTP/2 200 ... {"name":"browserpod-relay","ok":true,"roomRequiredForStatus":true}
```

A `404` with `error code: 1042` means the Worker has not been deployed in
your Cloudflare account yet. Free plan is enough (Workers 100k requests/day,
DO SQLite, WS hibernation; idle relay costs nothing). Prefer terminal?
`npx wrangler deploy` (or `npm run deploy:relay`).

### 2. Install the extension

- **Chrome/Edge/Brave:** download the Chrome zip from
  [Releases](https://github.com/shifatmasud/browserpod/releases), unzip,
  open `chrome://extensions`, enable Developer mode, **Load unpacked**.
- **Firefox:** download the Firefox zip, open `about:debugging`,
  **Load Temporary Add-on**, pick the zip (temporary until signed).

### 3. Connect extension to your relay

Open the BrowserPod popup → Settings → paste your relay URL → **Save**.
The extension generates its own device identity, registers only its hash
with your relay, and connects over secure WebSocket. Status turns **Live**.
The popup also carries a Setup instructions card with these steps.

### 4. Pair your agent

On Home tap **New code**. In your agent (Starfall or any MCP client) add:

```
URL:  https://browserpod-relay.<your-subdomain>.workers.dev/mcp?room=<shown in popup>
Pair: POST https://browserpod-relay.<your-subdomain>.workers.dev/pair?room=<shown in popup>
      {"code":"<6-digit>","name":"my-agent","scopes":["browser:read","browser:control"]}
      → Bearer token (shown once, stored hashed)
```

Pass `?room=<shown in popup>` (or the `x-browserpod-room` header) on `/pair`,
`/mcp`, and `/health?room=<shown in popup>` (`extensionOnline`). `/health`
without a room checks only that the Worker itself is deployed.

Codes expire in 5 minutes, work once, and burn after 10 wrong tries.
`browser:cookies` / `browser:evaluate` are separate opt-in scopes.
Never send the code to the agent in chat; type it only into the pairing
request you control.

### 5. Use it

Ask your agent to open a tab, snapshot a page, click, type, screenshot.
The glass pointer shows where it acts. **Pause** is a kill switch;
**Revoke** cuts a client off instantly. Typed text is never logged
(length only).

## Optional: local companion

Prefer no cloud at all? The companion stays available, just not default:
run `node companion/server.mjs` (prints pairing code + bridge secret),
switch Network in the popup to **Local Companion**, paste the bridge
secret, Save. The extension then holds a direct persistent WebSocket to
the companion (`/bridge/ws`, secret sent as first message, never in the
URL); long-poll remains only for older extensions. Reach it over your
tailnet/LAN for the direct path; `tailscale funnel 8765` is discovery/
public ingress only, not the per-step data plane. Persistent
systemd install: [docs/QUICKSTART.md](docs/QUICKSTART.md).
stdio/Docker (Glama): `npm run stdio` or the included Dockerfile starts
the companion on loopback and speaks newline JSON-RPC; tools/list works,
browser_* calls return extension_offline until a real extension pairs.

## Tools (22)

Read (`browser:read`): `browser_status` `browser_tabs` `browser_snapshot` (interactive
elements with refs, Playwright-MCP style) `browser_screenshot` `browser_console`
`browser_network` `browser_downloads` `browser_wait`
Control (`browser:control`, includes read): `browser_navigate` `browser_tab_new/close/focus`
`browser_click` (ref or x/y) `browser_type` `browser_key` `browser_scroll`
PodLink realtime ([docs/PODLINK.md](docs/PODLINK.md)): `browser_observe` (DOM/AX
snapshot + seq diffs, read) `browser_run` (local semantic-intent script under
lease) `browser_screencast` (CDP frames, ack + drop-old) `browser_interrupt`
(revoke lease, halt script, stop capture)
Gated, off unless paired with them: `browser_evaluate` (`browser:evaluate`),
`browser_cookies` (`browser:cookies`).

## Trust controls

- Pairing code only in the extension popup (or companion console in optional local mode); single-use, 5-minute expiry, burns after 10 wrong tries; tokens stored hashed.
- Scopes per client; evaluate/cookies are separate grants, hidden from tools/list otherwise.
- **Pause kill switch** in extension popup: refuses MCP tools and capture immediately.
- Revoke one/all clients from the popup (device-secret authed on the relay).
- Activity log: tool, scope, outcome, time. **Typed text never recorded — length only.**
- Chrome shows its yellow "started debugging this browser" banner while CDP is attached.
  That visibility is a feature; BrowserPod does not hide it.
- Relay sees tool traffic in transit (TLS both legs) — self-hosting means that relay is your own Cloudflare account, nobody else's. Device secret generated in the extension; only its SHA-256 hash is stored.

## Limitations (v0.2.0)

- Not on Chrome Web Store yet; load unpacked. Debugger permission is powerful — audit the code.
- No OAuth authorization-server flow yet (bearer pairing only); protected-resource metadata is served.
- MV3 service worker can sleep; relay/companion report `extension_offline` honestly instead of hanging. 20s keepalive ping/pong + 1-minute alarm reconnect dead sockets (no pong in 55s = close + backoff reconnect).
- Snapshot refs are per page-load; re-snapshot after navigation.
- Network log: method/url/status only, no bodies. Console/network capture starts on first attach.
- One browser profile per relay room. No CAPTCHA solving, no stealth, by design.

## Firefox

`npm run build` emits `dist/browserpod-firefox/` from `extension/` +
`extension/manifest.firefox.json` (gecko id, `webRequest` for the network log,
MAIN+isolated content scripts for console capture). Temporary add-ons do not
survive restarts; a persistent install needs a signed xpi (self-sign via AMO or
unbranded/Developer Edition with `xpinstall.signatures.required=false`).

Firefox has no `chrome.debugger`, so control runs on honest fallbacks:
`tabs.captureTab` for screenshots, `scripting.executeScript` `world:'MAIN'` for
`browser_evaluate` (subject to page CSP, unlike CDP), and **untrusted DOM
events** for click/type/key/scroll — most handlers fire, but `isTrusted`
checks and browser-level shortcuts (real Ctrl+A select-all, F5) do not.
Console capture hooks `console.*` at `document_start`; messages logged before
the hook are missed. The hook runs in the page's MAIN world, so any page script
can postMessage fake entries into the relay - console entries are not proof the
page produced them. Capture (console + network, both browsers) only records
while a relay (or optional companion secret) is configured and the owner is not paused; pause means no
new entries, matching Chrome's capture-while-attached model. Key events target the snapshot ref element in the MAIN
world (legacy `keyCode`/`which` are shadowed on) because pages like google.com
steal focus and read legacy key properties; even so, JS-driven UI state - an
open autocomplete dropdown swallowing the first Enter - is real behavior, so
agents should expect to retry keys like a human would. `npm run test:e2e:dom`
runs the real-Chrome e2e against a build without the `debugger` permission, so
every tool takes the Firefox DOM backend - same 51 checks, 51/51, also in CI.

## Test
`npm test` — relay pairing/scopes/dispatch/offline/pause/revoke/brute-force burn, companion server + stdio (optional path), UI status, design-system lint.

Real-Chrome e2e (loads the unpacked extension into full Chrome/Chromium,
headless=new; chrome-headless-shell cannot load extensions):
`CHROME_BIN=/path/to/chrome npm run test:e2e` — 27 checks, evidence in
[docs/proof/](docs/proof/). Chrome 137+ ignores `--load-extension`, so the
harness uses CDP `Extensions.loadUnpacked` with `--enable-unsafe-extension-debugging`.

MIT. Built with AI assistance, disclosed. Study notes: [docs/STUDY.md](docs/STUDY.md) · Security: [SECURITY.md](SECURITY.md)

## Pod UI and icons

Popup and options pages are built from ui/ (npm --prefix ui ci, then npm run build:ui); built assets land in extension/assets/. Icon sources and exports live in icons/.

Shade-DS design-system lint: `npm run lint:ds` fails CI on hardcoded colors/spacing, plain CSS borders, or raw `<button>` outside the exact Shade-DS core primitives (tokens live only in `ui/src/theme.ts`; reuse core Button/Input/Toggle/SegmentedTab). `npm run lint:ds:self-test` seeds one violation per category and proves the lint catches them. StateLayer motion is one shared token (`shadeStateLayerTransition`: 300ms Time.3x, ease-out grow, ease-in shrink) and tap highlight is transparent everywhere.

## Proof log

- 2026-12-15 **Real-Chrome e2e, 27/27 checks passed** in Google Chrome for
  Testing 159.0.8154.59, headless=new, unpacked extension loaded via CDP
  `Extensions.loadUnpacked`, companion + pairing over MCP JSON-RPC:
  status/tabs/navigate/snapshot (refs)/screenshot (real PNG 1100×600)/
  type/key Enter/wait/click (handler+fetch ran)/scroll/console/network
  (`/api/ping` 200), evaluate refused `scope_required`, typed text absent
  from activity log + state file, popup Pause refused tools, Resume restored,
  revoke → 401. Evidence: [docs/proof/e2e-chrome.json](docs/proof/e2e-chrome.json)
  · harness [test/e2e-chrome.mjs](test/e2e-chrome.mjs) (also writes
  `docs/proof/e2e-screenshot.png` locally on each run). Honest scope: local test
  page + fresh profile, not the owner's logged-in profile; that remains a
  load-unpacked on his machine, now de-risked.
- 2026-12-15 Upsy Chrome test attempt: Upsy browser is Chrome, but its tool
  surface refuses `chrome://extensions` ("Only web pages (http:// or https://)
  can be opened"), so an unpacked extension cannot be loaded there and the
  companion (127.0.0.1 on the agent VM) is not reachable from that Chrome.
  Closest equivalent verified instead: full companion↔bridge JSON-RPC e2e with
  a simulated extension (pair → initialize → tools/list → status/tabs/navigate
  https://example.com/snapshot/screenshot/click/type/console/network/wait,
  evaluate scope refused, typed text absent from activity log, pause refused
  tools, revoke → 401) plus `npm test` 7/7. Superseded by the real-Chrome
  e2e above.
