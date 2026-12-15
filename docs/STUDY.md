# Trained from the best — what BrowserPod took from each
- Chrome DevTools MCP (Google): token-optimized tools, small deterministic blocks,
  self-healing errors, category gating (evaluate off by default), reference-over-value.
  https://andrew.ooo/posts/chrome-devtools-mcp-review-google-browser-agent-debugging/
  https://cuizhanming.com/chrome-devtools-mcp-deep-dive-token-optimized-browser-tools/
- Playwright MCP (Microsoft): accessibility snapshot with stable refs as default perception,
  screenshot/vision as fallback, readOnly/destructive annotations, opt-in capability sets.
  https://github.com/microsoft/playwright-mcp
- browser-use: DOM+vision dual perception, indexed elements. Stagehand/Browserbase:
  atomic primitives, observe-before-act, secrets filled without model seeing them.
  https://dev.to/devtoaaron/browser-use-vs-stagehand-10-vs-v4-compared-2026-1e2c
- MCP spec streamable HTTP: single /mcp endpoint, JSON-RPC POST, Origin validation,
  localhost bind, protocol-version header. https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- chrome.debugger: alternate CDP transport, restricted domains, visible banner, cancel = detach.
  https://developer.chrome.com/docs/extensions/reference/api/debugger
- Native messaging (considered, not chosen for MVP): host manifest + stdio; long-poll bridge
  keeps companion a plain Node process anyone can audit/run. https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- WinPod/DroidPod: pairing code, scopes, pause/revoke, activity log, tsfunnel HTTPS.
  https://github.com/shifatmasud/winpod
