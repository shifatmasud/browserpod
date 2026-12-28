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

test('HoverPillRows is canonical shared pill glide, used by PodShell check/step rows', () => {
  const hover = fs.readFileSync(new URL('../ui/src/components/core/HoverPillRows.tsx', import.meta.url), 'utf8');
  // One free layer, transform x/y glide, scale-only circle, constant opacity.
  assert.match(hover, /animate=\{\{ x: rect\.left, y: rect\.top \}\}/);
  assert.match(hover, /x: shadeStateLayerTransition\.move, y: shadeStateLayerTransition\.move/);
  assert.match(hover, /initial=\{\{ scale: 0 \}\}/);
  assert.match(hover, /animate=\{\{ scale: visible \? 1 : 0 \}\}/);
  assert.match(hover, /opacity: shadeTokens\.Opacity\.Hover/);
  assert.match(hover, /onFocusCapture: handleFocus/); // keyboard focus follows pill
  assert.match(hover, /typeof pillRadius === 'number' \? `\$\{pillRadius\}px`/, 'Radius.Full number needs px unit or pill renders rectangular');
  assert.ok(!/animate=\{\{[^}]*\b(top|left|width|height):/.test(hover), 'no layout-animated hover layer');
  assert.ok(!/stiffness: 500/.test(hover), 'old Select spring removed');
  const shell = fs.readFileSync(new URL('../ui/src/PodShell.tsx', import.meta.url), 'utf8');
  assert.equal(shell.split('<HoverPillRows pillRadius={R.Full}').length - 1, 2, 'setup steps + system checks');
  assert.equal(shell.split('data-hover-row').length - 1, 4, 'every check/step row variant');
});

test('zero opacity animation and no Content3 text in ui/src', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(new URL(e.name + '/', dir)) : [new URL(e.name, dir)]);
  for (const f of walk(new URL('../ui/src/', import.meta.url))) {
    if (!/\.(tsx?|css)$/.test(f.pathname)) continue;
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/(initial|animate|exit|whileHover|whileTap)=\{\{[^}]*opacity/.test(src), f.pathname + ' opacity animation');
    assert.ok(!/transition:[^;\n]*opacity/.test(src), f.pathname + ' opacity transition');
  }
  for (const f of ['../ui/src/PodShell.tsx', '../ui/src/App.tsx']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!src.includes('Content[3]'), f + ' Content3 text');
  }
  // Static dimmers that lowered text contrast are gone.
  const seg = fs.readFileSync(new URL('../ui/src/components/core/SegmentedTab.tsx', import.meta.url), 'utf8');
  assert.ok(!seg.includes('opacity: isActive'), 'segmented inactive label not dimmed');
  const input = fs.readFileSync(new URL('../ui/src/components/core/Input.tsx', import.meta.url), 'utf8');
  assert.ok(!input.includes("Opacity.High"), 'input label not dimmed');
  // Button StateLayer circle is scale-only too (no width/height animation).
  const state = fs.readFileSync(new URL('../ui/src/components/core/sub-components/StateLayer.tsx', import.meta.url), 'utf8');
  assert.match(state, /animate=\{\{ scale: layer\.isActive \? 1 : 0 \}\}/);
  assert.ok(!/animate=\{\{ width:/.test(state), 'state layer layout animation');
});

test('buttons keep >=48 auto Shade padding with soft ripple', () => {
  const btn = fs.readFileSync(new URL('../ui/src/components/core/Button.tsx', import.meta.url), 'utf8');
  assert.match(btn, /minHeight: theme\.space\['Space\.5XL'\], minWidth: theme\.space\['Space\.5XL'\]/);
  assert.match(btn, /width: 'auto'/);
  assert.match(btn, /<RippleLayer/);
  const theme = fs.readFileSync(new URL('../ui/src/theme.ts', import.meta.url), 'utf8');
  assert.match(theme, /"5XL": 48/);
  assert.match(theme, /move: \{ duration: shadeSharedTokens\.Time\["3x"\] \/ 1000, ease: "easeOut" \}/);
});
