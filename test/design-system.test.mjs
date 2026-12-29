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
  // Check items are expandable cards, not buttons/pills: StateLayer
  // radius is the card Radius.L in both lists, never Radius.Full
  // (full pill corners peeked outside the Radius.L card border).
  assert.equal(shell.split('<HoverPillRows pillRadius={R.L}').length - 1, 2, 'setup + settings check cards, SL clipped to card Radius.L');
  assert.ok(!shell.includes('pillRadius={R.Full}'), 'no full-pill StateLayer on check cards');
  assert.equal(shell.split('data-hover-row data-check-card').length - 1, 1, 'one shared check-card renderer, whole card is the hover row');
  assert.match(shell, /borderRadius: R\.L, boxSizing: 'border-box', minWidth: 0/, 'check card radius L');
  assert.match(shell, /aria-expanded=\{open\}/, 'expandable card header state');
  assert.match(shell, /minHeight: S\['5XL'\]/, 'check card header >=48 touch target');
  // Header is a plain div (Shade Accordion pattern), never a Button.
  const cardFn = shell.slice(shell.indexOf('const checkCard'), shell.indexOf('return (\n    <main'));
  const header = cardFn.slice(cardFn.indexOf('tabIndex={0}'), cardFn.indexOf('<AnimatePresence'));
  assert.ok(!header.includes('<Button'), 'check card header is not a button');
  assert.match(cardFn, /<Plus size=\{S\.L\} weight="bold" \/>/, 'Shade Accordion Plus affordance');
  assert.match(cardFn, /animate=\{\{ rotate: open \? 45 : 0 \}\}/, 'Plus morph-rotates');
  // Morph layout, no jumpcut, zero fade: height-only Time.3x
  // easeOutBack (exact Shade Accordion), fully opaque.
  assert.match(cardFn, /initial=\{\{ height: 0 \}\} animate=\{\{ height: 'auto' \}\} exit=\{\{ height: 0 \}\}/, 'content height morph');
  assert.match(cardFn, /ease: \[0\.34, 1\.25, 0\.64, 1\]/, 'exact Shade Accordion easeOutBack');
  assert.ok(!/opacity/.test(cardFn), 'zero fade in check card expand');
  // Nested propagation: HoverPillRows re-measures on resize frames
  // so the StateLayer morphs with its parent card, full area.
  assert.match(hover, /new ResizeObserver/, 'SL tracks card morph');
  assert.match(hover, /observeRow\(next\)/, 'hovered card observed');
  assert.match(hover, /ro\.observe\(containerRef\.current\)/, 'sibling shifts re-measure');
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
  assert.match(btn, /width: fullWidth \? '100%' : 'auto'/);  // canonical fullWidth, no style override
  assert.match(btn, /<RippleLayer/);
  const theme = fs.readFileSync(new URL('../ui/src/theme.ts', import.meta.url), 'utf8');
  assert.match(theme, /"5XL": 48/);
  assert.match(theme, /move: \{ duration: shadeSharedTokens\.Time\["3x"\] \/ 1000, ease: "easeOut" \}/);
});
