import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

test('stdio: initialize, tools/list schemas, ping, honest no-extension error', async () => {
  const child = spawn(process.execPath, ['companion/stdio.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => { const m = JSON.parse(line); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const call = (id, method, params) => new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => reject(new Error('timeout ' + method)), 10000);
  });
  try {
    const init = await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'browserpod');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await call(2, 'tools/list');
    assert.ok(list.result.tools.length >= 16);
    for (const t of list.result.tools) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.ok('properties' in t.inputSchema, t.name + ' per-tool schema');
    }
    assert.deepEqual(list.result.tools.find(t => t.name === 'browser_navigate').inputSchema.required, ['url']);
    assert.deepEqual((await call(3, 'ping')).result, {});
    const status = await call(4, 'tools/call', { name: 'browser_status', arguments: {} });
    assert.match(status.result.content[0].text, /extension not connected/);
  } finally { child.stdin.end(); child.kill(); }
});
