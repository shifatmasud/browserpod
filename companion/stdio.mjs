// BrowserPod stdio transport (Glama / MCP hosts that launch a local process).
// Starts the companion on loopback only, pairs internally (no code printed to
// stdout), forwards newline-delimited JSON-RPC stdin -> /mcp -> stdout.
// Diagnostics go to stderr. Internal pairing grants read+control scopes by
// default; set BROWSERPOD_STDIO_SCOPES=browser:evaluate,browser:cookies only intentionally.
// Without a paired extension, tools/list works and browser_* calls return an
// honest "extension not connected" error.
import readline from 'node:readline';
import { createServer } from './server.mjs';

console.log = (...a) => console.error(...a); const scopes = (process.env.BROWSERPOD_STDIO_SCOPES || 'browser:read,browser:control').split(',').map(s => s.trim()).filter(Boolean);
const app = createServer({ pairingCode: process.env.BROWSERPOD_PAIRING_CODE || undefined, pairingScopes: scopes });
const addr = await app.listen(Number(process.env.BROWSERPOD_STDIO_PORT || 0), '127.0.0.1');
const base = 'http://127.0.0.1:' + addr.port;
const pairRes = await fetch(base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode(), name: 'stdio', scopes }) });
if (!pairRes.ok) { console.error('browserpod stdio: internal pairing failed'); process.exit(1); }
const { token } = await pairRes.json();
console.error('browserpod stdio ready (loopback, scopes: ' + scopes.join(',') + ')');
const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  let msg;
  try { msg = JSON.parse(trimmed); } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n');
    continue;
  }
  try {
    const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(msg) });
    const body = await res.text();
    if (msg.id !== undefined && body) process.stdout.write(body + '\n');
  } catch (e) {
    if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e && e.message || e) } }) + '\n');
  }
}
app.srv.close();
