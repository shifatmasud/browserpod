# Quickstart — optional local companion

> Default BrowserPod needs no companion: extension + your own Cloudflare
> Worker relay. See [README setup](../README.md#setup). This page is only
> for the optional everything-local companion path.

Companion as a persistent `systemd --user` service + Chrome extension + a paired
agent. About 5 minutes. Fast path: `companion/install.sh` does steps 2-3 (idempotent,
keeps an existing env file; `--uninstall` removes the unit). For a one-off run,
`node companion/server.mjs` and skip to [step 4](#4-load-the-extension).

## 1. Requirements

- Node.js 18+
- Chrome/Chromium with Developer mode (load unpacked)
- Linux with a systemd user session (for the service; not needed for foreground runs)

## 2. Install the companion

```sh
mkdir -p ~/.local/share/browserpod/companion ~/.config/browserpod
cp companion/server.mjs ~/.local/share/browserpod/companion/
```

Running from a stable copy means the service survives `git checkout`/clean in
the clone. Point `ExecStart` at the clone instead if you prefer to live on main.

## 3. Configure and start the service

Create `~/.config/browserpod/browserpod.env` (mode `0600`):

```sh
BROWSERPOD_BRIDGE_SECRET=<openssl rand -hex 24>
HOST=127.0.0.1
PORT=8765
```

Without `BROWSERPOD_BRIDGE_SECRET` a new secret is generated on every start and
the extension would need re-pasting after each restart. `BROWSERPOD_STATE` sets
the state directory (default `~/.browserpod`); `BROWSERPOD_TLS_CERT`/`_KEY`
enable direct TLS.

```sh
mkdir -p ~/.config/systemd/user
cp companion/browserpod.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now browserpod
systemctl --user status browserpod
journalctl --user -u browserpod -n 5   # prints the owner pairing code
```

Optional: `loginctl enable-linger "$USER"` so the service starts at boot without
a login session.

## 4. Load the extension

1. Chrome -> `chrome://extensions` -> enable **Developer mode** -> **Load
   unpacked** -> select `extension/`.
2. Click the BrowserPod action -> Companion URL `http://127.0.0.1:8765`, paste
   the bridge secret -> **Save**.

## 5. Pair the agent

The pairing code is printed by the service (`journalctl --user -u browserpod`)
and rotates after every pairing. Never send it to the agent in chat; only the
owner should use it.

```sh
curl -s http://127.0.0.1:8765/pair \
  -H 'Content-Type: application/json' \
  -d '{"code":"<code>","name":"my-agent","scopes":["browser:read","browser:control","browser:evaluate","browser:cookies"]}'
# -> {"token":"<bearer>", ...}
```

Register the MCP endpoint (streamable HTTP) in your agent, e.g. a Devin
`mcp_config.json` entry:

```json
{
  "mcpServers": {
    "browserpod": {
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## 6. Verify

```sh
curl -s http://127.0.0.1:8765/health
# {"ok":true,"extensionOnline":true,...}
```

Then call `browser_status` / `browser_tabs` from the agent.

## Remote browser (VM, second machine)

The extension dials out to the companion, so the browser can live anywhere that
reaches it. In the remote browser's popup set Companion URL to
`http://<host>:8765` (LAN/VM NAT: host is e.g. `10.0.2.2` for VirtualBox) and
set `HOST=0.0.0.0` in `browserpod.env` plus a LAN-scoped firewall rule. For
anything beyond a private LAN use `tailscale serve 8765` (or
`BROWSERPOD_TLS_CERT`/`_KEY`) so the bridge secret is not sent in cleartext.

## Troubleshooting

- `extensionOnline: false` -> popup Companion URL/secret; check
  `journalctl --user -u browserpod` for `401 bridge_auth` rejections.
- Service fails to start -> env file exists and is readable; `node` resolves in
  systemd's default search path (use an absolute path for nvm installs).
- Pause everything -> extension popup **Pause**; revoke a client ->
  `POST /admin/revoke` with the bridge secret (localhost only).
