#!/usr/bin/env node
// DOM-backend e2e: the same real-Chrome harness (test/e2e-chrome.mjs) run
// against an extension build WITHOUT the "debugger" permission, so
// chrome.debugger is undefined, hasCdp=false, and every tool takes the
// Firefox path: DOM events for input, captureVisibleTab for screenshots,
// webRequest for the network log, content-script console capture, and
// scripting world:'MAIN' for evaluate. Verifies the Firefox backend
// end-to-end in real Chrome without needing Marionette.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'extension');
const dir = path.join(root, 'dist', 'browserpod-dom');

// Variant manifest: Chrome base minus "debugger" -> DOM backend, plus
// "webRequest" + the console-capture content scripts the Firefox build uses.
const m = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
m.permissions = m.permissions.filter(p => p !== 'debugger').concat(['webRequest']);
m.content_scripts = [
  { matches: ['<all_urls>'], js: ['console-hook.js'], run_at: 'document_start', world: 'MAIN' },
  { matches: ['<all_urls>'], js: ['console-relay.js'], run_at: 'document_start' }];
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(src))
  if (f !== 'manifest.json' && f !== 'manifest.firefox.json')
    fs.cpSync(path.join(src, f), path.join(dir, f), {recursive:true});
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 1));
console.log('DOM-backend extension build:', dir);

const extra = [];
if (process.argv.includes('--evidence'))
  extra.push('--evidence', process.argv[process.argv.indexOf('--evidence') + 1]);
const r = spawnSync(process.execPath,
  [path.join(root, 'test', 'e2e-chrome.mjs'), ...extra],
  { stdio: 'inherit', env: { ...process.env, BP_EXT: dir, BP_EVIDENCE_NAME: 'e2e-dom' } });
process.exit(r.status ?? 1);
