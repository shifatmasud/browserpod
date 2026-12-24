# BrowserPod — your real Chrome, driven by your paired AI agent over MCP

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/shifatmasud/browserpod)

**Purpose:** Most people do not run a flagship agent cloud. They run one real Chrome,
logged into their real life, on a modest machine. BrowserPod lets an AI agent they
paired — and can pause or revoke in one click — control that browser fully over an
HTTPS JSON-RPC MCP server, with honest limits upfront.

Sibling of [WinPod](https://github.com/shifatmasud/winpod) (Windows PC) and
[DroidPod](https://github.com/HyunSeob/droidpod) (Android phone): same trust model —
owner pairing code, scopes, pause kill switch, revoke, activity log, typed text
never recorded.

## Honest architecture (read this first)

A Chrome extension **cannot listen on an HTTPS port**. No extension can. So BrowserPod is two parts:

```
AI agent ──HTTPS JSON-RPC (MCP streamable HTTP)──▶ companion (Node, 127.0.0.1:8765)
                                                      ▲ long-poll bridge (secret)
                                              Chrome extension (MV3)
                                                tabs · scripting · debugger/CDP
Public HTTPS:  tailscale funnel 8765  →  https://<host>.<tailnet>.ts.net/mcp
               (or BROWSERPOD_TLS_CERT/KEY for direct TLS)
```

## Run it

1. `node companion/server.mjs` — prints pairing code + bridge secret (owner only).
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/`.
   Firefox: `npm run build` → `about:debugging#/runtime/this-firefox` → **Load
   Temporary Add-on** → `dist/browserpod-firefox/manifest.json` (temporary until
   signed, see below).
3. Extension popup: paste bridge secret, Save.
4. `tailscale funnel 8765` for public HTTPS (optional; localhost works for local agents).
   **The companion URL must be loopback or real HTTPS.** Plain http on a LAN/VPN
   address is unreachable from extension pages in both browsers - Firefox upgrades
   the requests to HTTPS, Chrome blocks them as CORS. For a browser in another
   machine/VM, tunnel instead: `ssh -N -L 127.0.0.1:8765:127.0.0.1:8765 user@host`
   and keep the popup at `http://127.0.0.1:8765`.
5. Pair agent: `POST /pair {"code":"<owner code>","name":"my-agent","scopes":["browser:read","browser:control"]}`
   → bearer token. Code rotates after every pairing. Never send the code to the agent in chat;
   type it only into the pairing request you control.
6. Agent connects MCP streamable HTTP to `https://…/mcp` with `Authorization: Bearer <token>`.

Persistent install (systemd user service, remote browser, troubleshooting):
[docs/QUICKSTART.md](docs/QUICKSTART.md) · unit template: [companion/browserpod.service](companion/browserpod.service)

## stdio transport / Docker (Glama) — `npm run stdio` or the included Dockerfile (Node 20, non-root) starts the companion on loopback, pairs internally with browser:read+browser:control, and speaks newline JSON-RPC on stdin/stdout. No browser in the container: tools/list works, browser_* calls return extension_offline until a real extension pairs.  ## Tools (18)

Read (`browser:read`): `browser_status` `browser_tabs` `browser_snapshot` (interactive
elements with refs, Playwright-MCP style) `browser_screenshot` `browser_console`
`browser_network` `browser_downloads` `browser_wait`
Control (`browser:control`, includes read): `browser_navigate` `browser_tab_new/close/focus`
`browser_click` (ref or x/y) `browser_type` `browser_key` `browser_scroll`
Gated, off unless paired with them: `browser_evaluate` (`browser:evaluate`),
`browser_cookies` (`browser:cookies`).

## Trust controls

- Pairing code only on companion console; rotates after pairing; tokens stored hashed.
- Scopes per client; evaluate/cookies are separate grants, hidden from tools/list otherwise.
- **Pause kill switch** in extension popup + companion: refuses MCP tools and pairing.
- Revoke one/all clients (`POST /admin/revoke`, bridge-secret only).
- Activity log: tool, scope, outcome, time. **Typed text never recorded — length only.**
- Chrome shows its yellow "started debugging this browser" banner while CDP is attached.
  That visibility is a feature; BrowserPod does not hide it.
- Origin guard on /mcp (DNS-rebinding), binds 127.0.0.1 by default.

## Limitations (v0.1.0)

- Not on Chrome Web Store yet; load unpacked. Debugger permission is powerful — audit the code.
- No OAuth authorization-server flow yet (bearer pairing only); protected-resource metadata is served.
- MV3 service worker can sleep; companion reports `extension_offline` honestly instead of hanging.
- Snapshot refs are per page-load; re-snapshot after navigation.
- Network log: method/url/status only, no bodies. Console/network capture starts on first attach.
- One browser profile per companion. No CAPTCHA solving, no stealth, by design.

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
while a bridge secret is configured and the owner is not paused; pause means no
new entries, matching Chrome's capture-while-attached model. Key events target the snapshot ref element in the MAIN
world (legacy `keyCode`/`which` are shadowed on) because pages like google.com
steal focus and read legacy key properties; even so, JS-driven UI state - an
open autocomplete dropdown swallowing the first Enter - is real behavior, so
agents should expect to retry keys like a human would. `npm run test:e2e:dom`
runs the real-Chrome e2e against a build without the `debugger` permission, so
every tool takes the Firefox DOM backend - same 51 checks, 51/51, also in CI.

## Test
`npm test` — 7 tests: pairing rotation, origin guard, scoped tools/list, bridge roundtrip,
evaluate gate, typed-text-never-logged, pause/revoke, tool catalog.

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
