import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
test('agent overlay: browser border glow + cursor + label', () => {
  assert.match(src, /browserpod-agent-overlay/);
  assert.match(src, /box-shadow:inset 0 0 0 2px/);
  assert.match(src, /browserpod-pointer/);
  assert.match(src, /Agent controlling/);
  assert.match(src, /pointer-events:none/);
});
test('overlay lease refreshes and screenshot hides it', () => {
  assert.match(src, /__browserpodOverlayTimer=setTimeout/);
  assert.match(src, /browser_screenshot[\s\S]*?hideAgentOverlay\(t\.id\)/);
});
