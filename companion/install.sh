#!/usr/bin/env bash
# BrowserPod companion - install as a systemd --user service.
#
#   companion/install.sh             install/upgrade and start
#   companion/install.sh --uninstall stop and remove the unit (keeps env + state)
#
# Safe to re-run: an existing browserpod.env (and its bridge secret) is
# never overwritten.

set -euo pipefail

APP_DIR="$HOME/.local/share/browserpod"
CONF_DIR="$HOME/.config/browserpod"
ENV_FILE="$CONF_DIR/browserpod.env"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/browserpod.service"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "install.sh: $*" >&2; exit 1; }

if [ "${1:-}" = "--uninstall" ]; then
  systemctl --user disable --now browserpod.service 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
  echo "Removed $UNIT (env + state kept in $CONF_DIR and ~/.browserpod)."
  exit 0
fi

command -v node >/dev/null || die "node not found (need Node.js 18+)"
[ "$(node -e 'process.stdout.write(process.versions.node.split(".")[0])')" -ge 18 ] \
  || die "Node.js 18+ required, found $(node --version)"
systemctl --user is-system-running >/dev/null 2>&1 || systemctl --user status >/dev/null 2>&1 \
  || die "systemd --user session not available (no DBus session?)"

mkdir -p "$APP_DIR/companion" "$CONF_DIR" "$UNIT_DIR"
cp "$SRC_DIR/server.mjs" "$APP_DIR/companion/server.mjs"
cp "$SRC_DIR/browserpod.service" "$UNIT"

if [ ! -f "$ENV_FILE" ]; then
  if command -v openssl >/dev/null; then
    secret="$(openssl rand -hex 24)"
  else
    secret="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
  fi
  printf 'BROWSERPOD_BRIDGE_SECRET=%s\nHOST=127.0.0.1\nPORT=8765\n' "$secret" > "$ENV_FILE"
  echo "Wrote $ENV_FILE"
else
  echo "Keeping existing $ENV_FILE"
fi
chmod 600 "$ENV_FILE"

systemctl --user daemon-reload
systemctl --user enable --now browserpod.service
systemctl --user is-active --quiet browserpod.service \
  || die "service failed to start - check: journalctl --user -u browserpod -n 20"

PORT="$(sed -n 's/^PORT=//p' "$ENV_FILE" | head -1)"
PORT="${PORT:-8765}"

cat <<EOF
BrowserPod companion is running (systemd --user service 'browserpod').

Next steps:
  1. Chrome -> chrome://extensions -> Developer mode -> Load unpacked -> extension/
  2. Extension popup: Companion URL http://127.0.0.1:$PORT, paste
     BROWSERPOD_BRIDGE_SECRET from $ENV_FILE -> Save
  3. Pair your agent: the pairing code is in
       journalctl --user -u browserpod -n 5
     then POST /pair with it (see docs/QUICKSTART.md, step 5)

Health check: curl -s http://127.0.0.1:8765/health
EOF
