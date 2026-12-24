import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

test('Shade-DS lint passes and seeded violations are caught', () => {
  const lint = execFileSync('node', ['scripts/lint-design-system.mjs'], { encoding: 'utf8' });
  assert.match(lint, /design-system lint PASS/);
  const self = execFileSync('node', ['scripts/lint-design-system.mjs', '--self-test'], { encoding: 'utf8' });
  assert.match(self, /self-test PASS/);
  for (const id of ['hardcoded-color', 'plain-border', 'hardcoded-spacing', 'raw-button', 'tap-highlight', 'proximity-divider'])
    assert.ok(self.includes(id), id);
});

test('StateLayer shared 300ms easeOut/easeIn token, no tap color', () => {
  const theme = fs.readFileSync(new URL('../ui/src/theme.ts', import.meta.url), 'utf8');
  assert.match(theme, /shadeStateLayerTransition/);
  assert.match(theme, /grow: \{ duration: shadeSharedTokens\.Time\["3x"\] \/ 1000, ease: "easeOut" \}/);
  assert.match(theme, /shrink: \{ duration: shadeSharedTokens\.Time\["3x"\] \/ 1000, ease: "easeIn" \}/);
  assert.match(theme, /"3x": 300/);
  for (const f of ['../ui/src/components/core/sub-components/StateLayer.tsx', '../ui/src/components/core/HoverPillRows.tsx']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(src.includes('shadeStateLayerTransition'), f);
    assert.ok(!/ease:\s*\[/.test(src), f + ' no local ease copy');
  }
  const css = fs.readFileSync(new URL('../ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /-webkit-tap-highlight-color:\s*transparent/);
});
