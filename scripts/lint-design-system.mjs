#!/usr/bin/env node
// Shade-DS design-system lint (Shifat 2026-12-24): CI fails on hardcoded
// colors / spacing / plain borders / raw buttons outside the token source
// and the exact Shade-DS core primitives. Reuse Theme tokens + core
// components (Button/Input/Toggle/SegmentedTab) — never hardcode one-offs.
//
// Allowed, by design:
// - ui/src/theme.ts            the token source itself (hex/spacing live here)
// - .../theme-shim.ts          adapter mapping theme.ts -> Shade-DS rawTheme shape
// - ui/src/assets/*.svg        locked pod icons (Shifat-designed, Perfect)
// - ui/src/services/           audio, not visual styling
// - components/core/**         exact Shade-DS primitives may render the raw
//                              <button> that every other file must reuse via
//                              <Button>; RippleLayer's animated border ring is
//                              exact Shade-DS code (documented exemption).
// Zero (0 / 0px), percentages, inherit/full-viewport sizes are layout, not
// spacing tokens, and stay allowed. SVG path/viewBox geometry is artwork.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPACING_PROPS = [
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'gap', 'rowGap', 'columnGap', 'width', 'height', 'minWidth', 'maxWidth',
  'minHeight', 'maxHeight', 'fontSize', 'borderRadius', 'letterSpacing',
  'lineHeight', 'flexBasis', 'top', 'left', 'right', 'bottom',
].join('|');

const RULES = [
  { id: 'hardcoded-color', re: /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\s*\(/,
    msg: 'hardcoded color — use a Shade-DS palette token (theme.ts / getShadePalette)' },
  { id: 'plain-border', re: /\bborder(?:Top|Right|Bottom|Left|Width|Style|Color)?\s*:(?!\s*['"]?none\b)/,
    msg: "plain CSS border — use getBorder1px/getBorder1pxEdge/getOutline2px (border:'none' reset only)" },
  { id: 'hardcoded-spacing', re: new RegExp(`\\b(?:${SPACING_PROPS})\\s*:\\s*-?[1-9][0-9.]*(?:px|em|rem)?\\b|\\b(?:${SPACING_PROPS})\\s*:\\s*['"\`]-?[1-9][0-9.]*(?:px|em|rem)\\b|\\b(?:size|width|height|maxWidth|maxHeight)\\s*=\\{\\s*[1-9]`),
    msg: 'hardcoded spacing/size — use Shade-DS Space/Radius/Height/Type tokens' },
  { id: 'hardcoded-spacing-css', re: /(?:^|[;{]\s*)(?:padding|margin|gap|width|height|font-size|border-radius)\s*:\s*-?[1-9][0-9.]*(?:px|em|rem)/,
    msg: 'hardcoded CSS spacing/size — use var(--shade-*) tokens' },
  { id: 'proximity-divider', re: /margin:\s*`\$\{S\.(?:XL|2XL|3XL)\}px 0`/,
    msg: 'proximity inversion — in-card divider side margin must stay <= Space.L (group), under the Space.XL between-card gap; use the prox ladder' },
  { id: 'proximity-gap', re: /\bgap:\s*S\.(?:XL|2XL|3XL)\b/,
    msg: 'proximity inversion — in-card/header gap must stay <= Space.L (group), under the Space.XL between-card gap (DroidPod exact)' },
  { id: 'tap-highlight', re: /(?:-webkit-tap-highlight-color|WebkitTapHighlightColor)\s*:(?!\s*['"]?transparent\b)/,
    msg: 'tap highlight must be transparent (no tap color)' },
];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

export function lintSource(rel, src) {
  const out = [];
  const isCore = rel.includes('components/core/');
  const isRipple = rel.endsWith('sub-components/RippleLayer.tsx');
  stripComments(src).split('\n').forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.id === 'plain-border' && isRipple) continue; // exact Shade-DS ring
      if (rule.re.test(line)) out.push(`${rel}:${i + 1} [${rule.id}] ${rule.msg} :: ${line.trim().slice(0, 140)}`);
    }
    if (!isCore && /<(?:motion\.)?button\b/.test(line))
      out.push(`${rel}:${i + 1} [raw-button] raw <button> — reuse Shade-DS core <Button> :: ${line.trim().slice(0, 140)}`);
  });
  return out;
}

function collect(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collect(p, acc);
    else if (/\.(tsx?|css|html)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

export function lintRepo(base = root) {
  const skip = [
    'ui/src/theme.ts', 'ui/src/components/core/sub-components/theme-shim.ts',
  ];
  const files = [
    ...collect(path.join(base, 'ui/src')),
    ...['ui/popup.html', 'ui/options.html'].map(f => path.join(base, f)),
  ].filter(f => {
    const rel = path.relative(base, f).split(path.sep).join('/');
    return !skip.includes(rel) && !rel.startsWith('ui/src/assets/') && !rel.startsWith('ui/src/services/');
  });
  const violations = files.flatMap(f =>
    lintSource(path.relative(base, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));

  // Global invariants: no tap color anywhere; one shared StateLayer token.
  const css = fs.readFileSync(path.join(base, 'ui/src/styles.css'), 'utf8');
  if (!/-webkit-tap-highlight-color:\s*transparent/.test(css))
    violations.push('ui/src/styles.css [tap-highlight] global -webkit-tap-highlight-color: transparent missing');
  const theme = fs.readFileSync(path.join(base, 'ui/src/theme.ts'), 'utf8');
  if (!/shadeStateLayerTransition/.test(theme) || !/Time\["3x"\]/.test(theme)
      || !/ease:\s*"easeOut"/.test(theme) || !/ease:\s*"easeIn"/.test(theme))
    violations.push('ui/src/theme.ts [statelayer-token] shadeStateLayerTransition must be Time.3x (300ms) easeOut grow / easeIn shrink');
  for (const f of ['ui/src/components/core/sub-components/StateLayer.tsx',
                   'ui/src/components/core/HoverPillRows.tsx']) {
    const src = fs.readFileSync(path.join(base, f), 'utf8');
    if (!src.includes('shadeStateLayerTransition'))
      violations.push(`${f} [statelayer-token] must reuse shared shadeStateLayerTransition, not a local copy`);
    if (/ease:\s*\[/.test(stripComments(src)))
      violations.push(`${f} [statelayer-token] local ease array duplicates the shared token`);
  }
  // Proximity invariant (2026-12-24): PodShell owns one prox ladder
  // pair XS < label S < group L < card XL, divider uses group, page
  // grid gap uses card — in-card grouping can never invert vs cards.
  const shell = fs.readFileSync(path.join(base, 'ui/src/PodShell.tsx'), 'utf8');
  if (!/const prox = \{ pair: S\.XS, label: S\.S, group: S\.L, card: S\.XL \}/.test(shell))
    violations.push('ui/src/PodShell.tsx [proximity-ladder] prox ladder must be pair:S.XS label:S.S group:S.L card:S.XL');
  if (!/margin: `\$\{prox\.group\}px 0`/.test(shell))
    violations.push('ui/src/PodShell.tsx [proximity-divider] divider margin must reuse prox.group both sides (DroidPod/WinPod exact)');
  if (!/fieldLabel = \(s: string, top: number = prox\.group\)/.test(shell))
    violations.push('ui/src/PodShell.tsx [proximity-field-label] field label top must reuse prox.group (DroidPod/WinPod exact, never prox.card inside a card)');
  if (!/gap: prox\.card/.test(shell))
    violations.push('ui/src/PodShell.tsx [proximity-card-gap] page grid gap must reuse prox.card (between cards > in-card divider side)');
  return violations;
}

function selfTest() {
  const seeded = [
    // one seeded violation per category — lint MUST catch every one
    `export const Bad = () => <button style={{ color: '#ff0000', padding: 13, border: '1px solid red', WebkitTapHighlightColor: 'rgba(0,0,0,.2)' }}>x</button>;`,
    `export const Bad2 = () => <div style={{ marginTop: '17px', borderTop: '2px solid blue' }} />;`,
    'export const Bad3 = () => <div style={{ height: 0, margin: `${S.XL}px 0` }} />;',
    'export const Bad4 = () => <div style={{ display: "flex", gap: S.XL }} />;',
  ].join('\n');
  const found = lintSource('ui/src/SeededViolation.tsx', seeded);
  const ids = new Set(found.map(v => v.match(/\[([^\]]+)\]/)[1]));
  const need = ['hardcoded-color', 'plain-border', 'hardcoded-spacing', 'raw-button', 'tap-highlight', 'proximity-divider', 'proximity-gap'];
  const missing = need.filter(n => !ids.has(n));
  const clean = lintSource('ui/src/Clean.tsx',
    `export const Ok = () => <Button label="x" style={{ padding: S.L, margin: 0, border: 'none' }} />;`);
  if (missing.length || clean.length) {
    console.error('design-system lint SELF-TEST FAILED', { missing, clean, found });
    process.exit(1);
  }
  console.log(`design-system lint self-test PASS: seeded violations caught (${[...ids].join(', ')}), clean token code passes`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const violations = lintRepo();
    if (violations.length) {
      console.error(`design-system lint FAILED (${violations.length}):\n` + violations.join('\n'));
      process.exit(1);
    }
    console.log('design-system lint PASS: no hardcoded colors/spacing/borders/raw buttons; proximity ladder pair XS<label S<group L<card XL; StateLayer 300ms easeOut/easeIn shared token; no tap color');
  }
}
