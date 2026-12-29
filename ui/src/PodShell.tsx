import React, { useState } from 'react';
import { Sun, Moon, Check, Circle, Plus } from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'framer-motion';
import Button from './components/core/Button';
import Input from './components/core/Input';
import Toggle from './components/core/Toggle';
import SegmentedTab from './components/core/SegmentedTab';
import { HoverPillRows } from './components/core/HoverPillRows';
import { AnimatePresence, MorphDiv, MorphExpand, MorphHeader, MorphPageSwap, MorphPresence, MorphRoot, MorphRow, MorphSection } from './components/core/sub-components/Morph';
import { diffusedBorderColor, diffusedBorderStrongOpacity, getBorder1px, getBorder1pxEdge, getShadePalette, shadeFonts, shadeTokens, type ShadeResolvedTheme } from './theme';

/* Unified pod UI — byte-identical in DroidPod (fork), WinPod, BrowserPod.
   Layout reuses the current DroidPod app EXACTLY:
   header (icon + name | theme toggle + Home/Settings),
   Home: Paused/Live banner + Resume/Pause, alert banner + Fix,
   Pairing code Copy/New + MCP URL Copy/Share card,
   Access & Protection (clients Revoke All/Revoke, guard toggle,
   control indicator toggle, keep-awake toggle, screenshots row).
   Settings: Network segmented + hostname Save & Restart,
   system checks card, notification webhook card, then device
   extras, debug console, reset last.
   Shade-DS styling only. No bottom/footer text. */

export type PodClient = { id: string; name: string; meta: string };
export type PodToggleRow = { label: string; body: string; on: boolean; onToggle: () => void };
export type PodCheck = { label: string; ok: boolean; detail?: string; actionLabel?: string; onAction?: () => void; waiting?: boolean; subDone?: string; subProgress?: string; extra?: React.ReactNode };

/* Agent prompt (OG DroidPod): the pairing card carries one copy
   button whose label/hint switch by state — "Copy setup prompt"
   before any agent is paired (enables MCP use: connector or
   direct-HTTP pairing), "Copy first prompt" after pairing.
   Copy is the OG DroidPod wording, adapted only where a pod's
   device, scopes, status tool or auth route truly differ. */
export type PodAgentPrompt = { hint: string; label: string; copied?: boolean; onCopy: () => void };
export function agentSetupPrompt(o: {
  device: string; pod: string; url: string; guide?: string; tailnet?: boolean;
  scopes: string; statusTool: string; skill?: string; pairUrl?: string;
}): string {
  const skill = o.skill ? ` If ${o.statusTool} succeeds and you support skills, offer to install the optional ${o.pod} skill (${o.skill}) once. Install it only with my explicit consent.` : '';
  if (o.pairUrl) return `Help me connect ${o.device} via ${o.pod} at ${o.url} using Streamable HTTP. If there is no MCP connector menu or it fails, do not stop just because that menu is missing: check whether your shell or HTTP tool (such as curl or Python) can send HTTPS requests and save tokens privately in a workspace file (never in chat or logs), and if so pair directly: POST the pairing code I give you to ${o.pairUrl} with scopes ${o.scopes}, save the returned token privately, and call MCP with it as a Bearer token. Only if neither route works, guide me through connector settings and report which step failed. I will give you the pairing code only in this chat when you ask for it; it works once and expires in 5 minutes. Once paired, call ${o.statusTool} and report any setup issues.${skill}`;
  return `Help me connect ${o.device} via ${o.pod} at ${o.url} using Streamable HTTP and OAuth${o.guide ? ` (guide: ${o.guide})` : ''}.${o.tailnet ? ' The MCP client must be on my tailnet.' : ''} If there is no MCP connector menu or it fails, do not stop just because that menu is missing: check whether your shell or HTTP tool (such as curl or Python) can send HTTPS requests and save tokens privately in a workspace file (never in chat or logs), and if so use RFC 8628 Device Flow (register for urn:ietf:params:oauth:grant-type:device_code, request ${o.scopes} without a localhost callback, show the request code and verification link, poll for approval) to call MCP directly. Only if neither route works, guide me through connector settings and report which step failed. I will enter the pairing code only on the ${o.pod} consent page. Once authorized, call ${o.statusTool} and report any setup issues.${skill}`;
}
export function agentFirstPrompt(o: { device: string; pod: string; statusTool: string; skill?: string; demo: string }): string {
  const skill = o.skill ? ` If ${o.statusTool} succeeds and you support skills, offer to install the optional ${o.pod} skill (${o.skill}) once. Install it only with my explicit consent.` : '';
  return `Call ${o.statusTool} to check ${o.device}.${skill} Based on my goals, suggest three useful tasks you can do with it. Offer a ${o.demo} demo. Wait for me to choose.`;
}
export const agentPromptHint = (paired: boolean, tailnet: boolean) => paired
  ? 'Paste the first prompt into a paired agent to check the connection and get ideas.'
  : tailnet
    ? 'Use a client on your tailnet. Cloud agents need Public Funnel in Settings.'
    : `Paste the setup prompt into Muse, Grok Bot or another agent. If needed, add the MCP URL in connector settings.`;

export type PodShellProps = {
  name: string;
  icon: React.ReactNode;
  mode: ShadeResolvedTheme;
  onToggleMode: () => void;
  page: string; // 'home' | 'settings'
  onPage: (page: string) => void;
  paused: boolean;
  offline?: boolean;
  pauseBody: string;
  onPauseToggle: () => void;
  alert?: { text: string; actionLabel: string; onAction: () => void };
  pairingCode: string;
  pairingHelper: string;
  codeCopied?: boolean;
  onCopyCode: () => void;
  onNewCode: () => void;
  newCodeLabel?: string;
  /* Adapter slot inside Access & Protection (scope choice lives
     with access, never in the Pairing card). */
  accessExtra?: React.ReactNode;
  mcpUrl: string;
  urlCopied?: boolean;
  onCopyUrl: () => void;
  onShareUrl: () => void;
  agentPrompt?: PodAgentPrompt;
  clients: PodClient[];
  onRevoke: (client: PodClient) => void;
  onRevokeAll: () => void;
  guard: PodToggleRow;
  control: PodToggleRow;
  screenshots: { label: string; body: string; actionLabel: string; onAction: () => void };
  homeExtra?: React.ReactNode;
  network: {
    value: string;
    options: { id: string; title: string }[];
    helper: string;
    onChange: (id: string) => void;
    hostnameLabel: string;
    hostname: string;
    onHostname: (v: string) => void;
    onSaveHostname: () => void;
    saveLabel?: string;
    /* Progressive disclosure: manual hostname paste is advanced.
       Hidden behind one text action until the owner asks for it;
       the 1-tap path on Home stays the only primary action. */
    advanced?: boolean;
    advancedLabel?: string;
  };
  keepScreen: PodToggleRow;
  webhook: {
    status: string; body: string; url: string; secret: string; apps: string;
    onUrl: (v: string) => void; onSecret: (v: string) => void; onApps: (v: string) => void;
    onSave: () => void; onTest: () => void; note: string;
    /* Platform adapter copy; defaults are the DroidPod wording. */
    appsLabel?: string; appsPlaceholder?: string; appsHint?: string; secretPlaceholder?: string;
  };
  checks: PodCheck[];
  /* One setup first screen, identical across pods: shown until
     every check passes or the owner continues. Steps are `checks`. */
  setup?: { intro: string; canSkip: boolean; onContinue: () => void;
    restricted?: { title: string; body: string; actionLabel?: string; onAction?: () => void };
    tailnetHint?: { text: string; onClick: () => void } };
  settingsExtra?: React.ReactNode;
  /* Diagnostics only (shared shape); platform debug extras and
     reset ride the settingsAfter adapter slot, never new props. */
  debug?: {
    diagnostics: string;
    copied?: boolean; onCopyDiagnostics: () => void;
    checkLabel: string; onCheck: () => void;
  };
  settingsAfter?: React.ReactNode;
  notice?: string;
  maxWidth?: number;
};

export default function PodShell(props: PodShellProps) {
  const { mode, page, paused } = props;
  const [checksChoice, setChecksChoice] = useState<boolean | null>(null);
  // Per-check-card expand overrides; default follows state (setup:
  // current step open, settings: not-ready open) until tapped.
  const [checkOpen, setCheckOpen] = useState<Record<string, boolean>>({});
  const reducedMotion = useReducedMotion();
  const [networkOpen, setNetworkOpen] = useState(false);
  const p = getShadePalette(mode);
  const S = shadeTokens.Space, R = shadeTokens.Radius, T = shadeTokens.Type.Readable;
  const card: React.CSSProperties = { background: p.Base.Surface[2], borderRadius: R.XL, padding: S.XL, boxSizing: 'border-box', minWidth: 0, ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) };
  const banner = (tone: 'warning' | 'success'): React.CSSProperties => ({
    background: tone === 'warning' ? p.Warning.Surface[1] : p.Success.Surface[1],
    borderRadius: R.XL, padding: S.XL, boxSizing: 'border-box', minWidth: 0,
    ...getBorder1px(diffusedBorderColor(tone === 'warning' ? p.Warning.Content[1] : p.Success.Content[1], diffusedBorderStrongOpacity)),
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L,
  });
  /* DroidPod/WinPod exact ladder: pair XS title->body, label S
     overline->field, group L inside a card (field stack + divider
     both sides), card XL only between cards. In-card gaps must stay
     under the between-card gap or grouping inverts. */
  const prox = { pair: S.XS, label: S.S, group: S.L, card: S.XL };
  const title = (s: string) => <h2 style={{ margin: 0, color: p.Base.Content[1], fontFamily: shadeFonts.Readable, fontSize: T.Title.M.fontSize, fontWeight: T.Title.M.fontWeight, lineHeight: T.Title.M.lineHeight }}>{s}</h2>;
  const body = (s: string) => <p style={{ margin: `${prox.pair}px 0 0`, color: p.Base.Content[2], fontFamily: shadeFonts.Readable, fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>{s}</p>;
  const label = (s: string) => <span style={{ color: p.Base.Content[2], fontFamily: shadeFonts.Readable, fontSize: T.Label.L.fontSize, fontWeight: T.Label.L.fontWeight, lineHeight: T.Label.L.lineHeight, letterSpacing: T.Label.L.letterSpacing }}>{s}</span>;
  const fieldLabel = (s: string, top: number = prox.group) => <div style={{ margin: `${top}px 0 ${prox.label}px`, color: p.Base.Content[2], fontFamily: shadeFonts.Readable, fontSize: T.Label.L.fontSize, fontWeight: T.Label.L.fontWeight, lineHeight: T.Label.L.lineHeight }}>{s}</div>;
  const divider = <div aria-hidden="true" style={{ height: 0, margin: `${prox.group}px 0`, ...getBorder1pxEdge(diffusedBorderColor(p.Base.Content[1]), 'bottom') }} />;
  // Text actions reuse the exact Shade-DS Button (tertiary), never a
  // raw button element: same StateLayer hover (Time.3x), no tap highlight.
  const textLink = (text: string, onClick: () => void, state: 'default' | 'error' | 'success' = 'default') => (
    <Button variant="tertiary" state={state} size="S" label={text} onClick={onClick}
      style={{ height: 'auto', padding: `${S.S}px ${S.L}px`, margin: `-${S.S}px -${S.L}px`, fontFamily: shadeFonts.Readable, fontSize: T.Label.L.fontSize, fontWeight: T.Label.L.fontWeight, lineHeight: T.Label.L.lineHeight, whiteSpace: 'nowrap' }} />
  );
  const toggleRow = (r: PodToggleRow) => (
    <MorphDiv style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: S.L }}>
      <MorphDiv style={{ flex: 1, minWidth: 0 }}><div style={{ color: p.Base.Content[1], fontFamily: shadeFonts.Readable, fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight, lineHeight: T.Title.S.lineHeight }}>{r.label}</div>{r.body ? body(r.body) : null}</MorphDiv>
      <MorphDiv style={{ flex: 'none', height: T.Title.S.lineHeight, display: 'flex', alignItems: 'center' }}><Toggle ariaLabel={r.label} isOn={r.on} onToggle={r.onToggle} /></MorphDiv>
    </MorphDiv>
  );
  const ready = props.checks.filter(c => c.ok).length;
  // Quiet when ready, expanded when action is needed; tap overrides.
  const checksOpen = checksChoice ?? ready < props.checks.length;
  const setChecksOpen = (v: boolean) => setChecksChoice(v);
  const setupPending = !!props.setup && props.checks.some(c => !c.ok);
  const currentStep = props.checks.findIndex(c => !c.ok);
  const stepIcon = (c: PodCheck, i: number) => c.ok
    ? <span aria-hidden="true" style={{ flex: 'none', width: S.XL + S.XS, height: S.XL + S.XS, borderRadius: R.Full, background: p.Success.Surface[1], color: p.Success.Content[1], display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={S.L} weight="bold" /></span>
    : <Circle size={S.XL + S.XS} weight="bold" color={i === currentStep ? p.Success.Content[1] : p.Base.Content[2]} />;

  /* Check items are expandable cards, not buttons (Shifat
     2026-12-29). Exact Shade-DS Accordion pattern adapted to a
     card: header is a plain div (never <Button>, never a pill),
     Plus morph-rotates 45deg, content morphs height-only at
     Time.3x easeOutBack, fully opaque, zero fade/blur/y-slide.
     The whole card is the data-hover-row at Radius.L, so the one
     shared StateLayer covers the full card area (header + expanded
     content) clipped to Radius.L — no pill corners peeking out.
     Layout morph propagates through nested layers: content height
     morphs, the card and siblings glide with it in flow, and
     HoverPillRows re-measures the card every morph frame so the
     StateLayer morphs with its parent card, no nested jumpcut. */
  const checkCard = (c: PodCheck, section: 'setup' | 'settings', defaultOpen: boolean,
    actionVariant: 'primary' | 'secondary', icon: React.ReactNode, emphasis: boolean) => {
    const key = `${section}:${c.label}`;
    const open = checkOpen[key] ?? defaultOpen;
    const toggle = () => setCheckOpen(prev => ({ ...prev, [key]: !open }));
    const showExtra = section === 'setup' && !!c.extra;
    const hasContent = !!(c.detail || showExtra || (c.actionLabel && c.onAction) || c.subDone || c.subProgress || c.waiting);
    const contentId = `check-${section}-${c.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    return (
      <div key={c.label} data-hover-row data-check-card={section} data-check-open={open}
        style={{ position: 'relative', zIndex: 1, borderRadius: R.L, boxSizing: 'border-box', minWidth: 0, ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) }}>
        <div tabIndex={0} aria-expanded={open} aria-controls={contentId} aria-label={`${c.label} details`}
          onClick={toggle}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
          style={{ display: 'flex', alignItems: 'center', gap: S.M, minHeight: S['5XL'], padding: `${S.M}px ${S.L}px`, boxSizing: 'border-box', cursor: 'pointer', userSelect: 'none', WebkitTapHighlightColor: 'transparent', borderRadius: R.L }}>
          {icon}
          <span style={{ flex: 1, minWidth: 0, color: p.Base.Content[1], fontSize: T.Body.L.fontSize, lineHeight: T.Body.L.lineHeight, fontWeight: emphasis || open ? T.Title.M.fontWeight : T.Body.L.fontWeight }}>{c.label}</span>
          <motion.span aria-hidden="true" initial={false}
            animate={{ rotate: open ? 45 : 0 }}
            transition={reducedMotion ? { duration: 0 } : { duration: shadeTokens.Time['3x'] / 1000, ease: [0.4, 0, 0.2, 1] }}
            style={{ flex: 'none', display: 'flex', color: open ? p.Base.Content[1] : p.Base.Content[2] }}>
            <Plus size={S.L} weight="bold" />
          </motion.span>
        </div>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div key="content" id={contentId}
              initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }}
              transition={{ height: reducedMotion ? { duration: 0 } : { duration: shadeTokens.Time['3x'] / 1000, ease: [0.34, 1.25, 0.64, 1] } }}
              style={{ overflow: 'hidden', borderRadius: R.L }}>
              <div style={{ padding: `0 ${S.L}px ${S.L}px`, boxSizing: 'border-box' }}>
                <div style={{ marginLeft: S['3XL'], minWidth: 0 }}>
                  {c.detail ? body(c.detail) : !hasContent ? body(c.ok ? 'Ready. Nothing to do here.' : 'Not ready yet.') : null}
                  {c.subDone && body(c.subDone)}
                  {c.subProgress && body(c.subProgress)}
                  {c.waiting && body('Waiting…')}
                  {showExtra && <div style={{ marginTop: c.detail ? S.L : 0 }}>{c.extra}</div>}
                  {c.actionLabel && c.onAction && <div style={{ marginTop: S.L }}>
                    <Button variant={actionVariant} size="L" label={c.actionLabel} onClick={c.onAction} />
                  </div>}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <main style={{ WebkitTapHighlightColor: 'transparent', minHeight: '100dvh', background: p.Base.Surface[1], color: p.Base.Content[1], fontFamily: shadeFonts.Readable, padding: `${S.L}px ${S.L}px ${S.XL}px`, boxSizing: 'border-box' }}>
      <MorphRoot>
      <MorphDiv style={{ maxWidth: props.maxWidth ?? (S['14XL'] + S['13XL'] + S['3XL']), width: '100%', margin: '0 auto', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: prox.card, boxSizing: 'border-box' }}>
        <MorphHeader style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: S.S }}>
          <MorphDiv style={{ display: 'flex', alignItems: 'center', gap: S.S, minWidth: 0 }}>
            <MorphDiv style={{ flex: 'none', display: 'flex' }}>{props.icon}</MorphDiv>
            <h1 style={{ margin: 0, fontSize: T.Title.M.fontSize, lineHeight: T.Title.M.lineHeight, fontWeight: T.Title.M.fontWeight, whiteSpace: 'nowrap' }}>{props.name}</h1>
          </MorphDiv>
          <MorphDiv style={{ display: 'flex', alignItems: 'center', gap: S.M }}>
            <MorphDiv style={{ flex: 'none' }}><Button variant="secondary" size="M" style={{ width: S['3XL'], height: S['3XL'], flex: 'none' }} aria-label={mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              icon={mode === 'dark' ? <Sun size={S.L + S.XS} weight="bold" /> : <Moon size={S.L + S.XS} weight="bold" />} onClick={props.onToggleMode} /></MorphDiv>
            <MorphDiv style={{ width: `min(${S['9XL'] + S['5XL']}px, calc(100vw - ${S['9XL'] + S['5XL'] + S['3XL'] + S.XL + S.L + S.S}px))`, flex: 'none' }}>
              <SegmentedTab ariaLabel={`${props.name} pages`} layoutId="pod-pages" activeTab={page} onTabClick={props.onPage}
                tabs={[{ id: 'home', title: 'Home' }, { id: 'settings', title: 'Settings' }]} />
            </MorphDiv>
          </MorphDiv>
        </MorphHeader>

        <MorphPresence open={!!props.notice} collapseGap={prox.card}>
          <MorphDiv id="msg" role="status" style={{ ...card, padding: `${S.L}px ${S.XL}px`, background: p.Success.Surface[1], color: p.Success.Content[1], fontSize: T.Body.M.fontSize }}>{props.notice}</MorphDiv>
        </MorphPresence>

        <MorphPageSwap activeKey={page === 'home' && setupPending ? 'setup' : page} style={{ gap: prox.card }}>
        {page === 'home' && <>
          {setupPending && props.setup && <>
          <MorphSection style={card} aria-label="Finish setup">
            <MorphDiv style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: S.L }}>{title('Finish setup')}{label(`${props.checks.filter(c=>c.ok).length} of ${props.checks.length} ready`)}</MorphDiv>
            {body(props.setup.intro)}
            <MorphPresence open={!!props.setup.restricted}><MorphDiv style={{ marginTop: prox.group, background: p.Warning.Surface[1], borderRadius: R.L, padding: S.L, ...getBorder1px(diffusedBorderColor(p.Warning.Content[1], shadeTokens.Opacity.Light)) }}>
              <div style={{ color: p.Warning.Content[1], fontSize: T.Title.M.fontSize, fontWeight: T.Title.M.fontWeight, lineHeight: T.Title.M.lineHeight }}>{props.setup.restricted?.title}</div>
              {body(props.setup.restricted?.body ?? '')}
              <MorphExpand open={!!(props.setup.restricted?.actionLabel && props.setup.restricted?.onAction)}><div style={{ marginTop: S.L }}><Button variant="secondary" size="L" label={props.setup.restricted?.actionLabel ?? ''} onClick={props.setup.restricted?.onAction} /></div></MorphExpand>
            </MorphDiv></MorphPresence>
            <HoverPillRows pillRadius={R.L} style={{ display: 'grid', gap: prox.label, marginTop: prox.group }}>
              {props.checks.map((c, i) => checkCard(c, 'setup', i === currentStep, 'primary', stepIcon(c, i), i === currentStep))}
            </HoverPillRows>
          </MorphSection>
          <MorphPresence open={!!props.setup.tailnetHint} collapseGap={prox.card}><div style={{ marginTop: S.L }}><Button variant="tertiary" size="M" onClick={props.setup.tailnetHint?.onClick}><span style={{ display: 'block', flex: 1, minWidth: 0, whiteSpace: 'normal', textAlign: 'left' }}>{props.setup.tailnetHint?.text}</span></Button></div></MorphPresence>
          <MorphPresence open={props.setup.canSkip} collapseGap={prox.card}><div style={{ marginTop: S.L }}>{textLink('Continue without all permissions \u2192', props.setup.onContinue)}</div></MorphPresence>
          </>}
          {!setupPending && <>
          <MorphSection style={banner(paused || props.offline ? 'warning' : 'success')} aria-label="Status">
            <MorphDiv>
              <MorphDiv style={{ display: 'flex', alignItems: 'center', gap: S.S, flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
                <span aria-hidden="true" style={{ flex: 'none', width: S.S, height: S.S, borderRadius: R.Full, background: paused || props.offline ? p.Warning.Surface[1] : p.Success.Surface[1], ...getBorder1px(diffusedBorderColor(paused || props.offline ? p.Warning.Content[1] : p.Success.Content[1])) }} />
                <span style={{ color: paused || props.offline ? p.Warning.Content[1] : p.Success.Content[1], fontSize: T.Title.M.fontSize, fontWeight: T.Title.M.fontWeight }}>{paused ? 'Paused' : props.offline ? 'Offline' : 'Live'}</span>
              </MorphDiv>
              {body(props.pauseBody)}
            </MorphDiv>
            <MorphDiv style={{ flex: 'none' }}><Button id="pause" variant="primary" size="L" label={paused ? 'Resume' : 'Pause'} onClick={props.onPauseToggle} /></MorphDiv>
          </MorphSection>

          <MorphPresence open={!!props.alert} collapseGap={prox.card}>
          <MorphSection style={banner('warning')} aria-label="Needs attention">
            <span style={{ color: p.Warning.Content[1], fontSize: T.Body.L.fontSize }}>{props.alert?.text}</span>
            <MorphDiv style={{ flex: 'none' }}><Button variant="secondary" size="L" label={props.alert?.actionLabel ?? ''} onClick={props.alert?.onAction} /></MorphDiv>
          </MorphSection>
          </MorphPresence>

          <MorphSection style={card} aria-label="Pairing">
            <MorphDiv style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L }}>
              {label('Pairing code')}
              <div style={{ display: 'flex', gap: S.L }}>
                {textLink(props.codeCopied ? 'Copied' : 'Copy', props.onCopyCode, props.codeCopied ? 'success' : 'default')}
                {textLink(props.newCodeLabel ?? 'New', props.onNewCode)}
              </div>
            </MorphDiv>
            <MorphDiv style={{ fontFamily: shadeFonts.Readable, fontSize: S['3XL'], lineHeight: `${S['5XL']}px`, fontWeight: T.Title.M.fontWeight, letterSpacing: S.S, color: p.Base.Content[1], margin: `${S.M}px 0 0` }}>{props.pairingCode}</MorphDiv>
            {body(props.pairingHelper)}
            {divider}
            <MorphDiv style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L }}>
              {label('MCP URL')}
              <div style={{ display: 'flex', gap: S.L }}>
                {textLink(props.urlCopied ? 'Copied' : 'Copy', props.onCopyUrl, props.urlCopied ? 'success' : 'default')}
                {textLink('Share', props.onShareUrl)}
              </div>
            </MorphDiv>
            <MorphDiv style={{ fontFamily: shadeFonts.Data, fontSize: T.Body.M.fontSize, marginTop: prox.label, overflowWrap: 'break-word', wordBreak: 'normal' }}>{props.mcpUrl.split(/(?<=[/?&=._-])/).flatMap((seg,i)=>(i?[<wbr key={i}/>,seg]:[seg]))}</MorphDiv>
            <MorphPresence open={!!props.agentPrompt}><MorphDiv style={{ marginTop: prox.group }}>
              <Button variant="secondary" state={props.agentPrompt?.copied ? 'success' : 'default'} size="M" label={props.agentPrompt?.copied ? 'Copied' : props.agentPrompt?.label ?? ''} onClick={props.agentPrompt?.onCopy} />
              {body(props.agentPrompt?.hint ?? '')}
            </MorphDiv></MorphPresence>
          </MorphSection>

          <MorphSection style={card} aria-label="Access and protection">
            {title('Access & Protection')}
            <MorphDiv style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L, marginTop: prox.group }}>
              <MorphDiv>
                <div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>Connected clients</div>
                {body(`${props.clients.length} connected`)}
              </MorphDiv>
              <MorphExpand open={props.clients.length > 0} style={{ flex: 'none' }}><Button variant="primary" state="error" size="M" label="Revoke All" onClick={props.onRevokeAll} /></MorphExpand>
            </MorphDiv>
            <MorphPresence open={props.clients.length > 0}>
            <MorphDiv style={{ marginTop: S.L, background: p.Base.Surface[1], borderRadius: R.L, padding: `0 ${S.L}px`, ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) }}>
              <AnimatePresence initial={false}>
              {props.clients.map((c, i) => (
                <MorphRow key={c.id}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L, padding: `${S.L}px 0`, ...(i > 0 ? getBorder1pxEdge(diffusedBorderColor(p.Base.Content[1]), 'top') : {}) }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: T.Body.L.fontSize }}>{c.name}</div>
                    <div style={{ color: p.Base.Content[2], fontSize: T.Body.S.fontSize, marginTop: S.XS }}>{c.meta}</div>
                  </div>
                  {textLink('Revoke', () => props.onRevoke(c), 'error')}
                </div>
                </MorphRow>
              ))}
              </AnimatePresence>
            </MorphDiv>
            </MorphPresence>
            <MorphPresence open={!!props.accessExtra}><>{divider}{props.accessExtra}</></MorphPresence>
            {divider}
            {toggleRow(props.guard)}
            {divider}
            {toggleRow(props.control)}
            {divider}
            {toggleRow(props.keepScreen)}
            {divider}
            <MorphDiv style={{ display: 'flex', flexDirection: 'column', gap: S.M }}>
              <MorphDiv style={{ minWidth: 0 }}>
                <div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>{props.screenshots.label}</div>
                {body(props.screenshots.body)}
              </MorphDiv>
              <MorphDiv style={{ flex: 'none', alignSelf: 'flex-start' }}><Button variant="primary" size="L" label={props.screenshots.actionLabel} onClick={props.screenshots.onAction} /></MorphDiv>
            </MorphDiv>
          </MorphSection>
          {props.homeExtra}
          </>}
        </>}

        {page === 'settings' && <>
          <MorphSection style={card} aria-label="Network">
            {title('Network')}
            <MorphDiv style={{ marginTop: S.L }}>
              <SegmentedTab nested ariaLabel="Network" layoutId="pod-network" activeTab={props.network.value} onTabClick={props.network.onChange} tabs={props.network.options} />
            </MorphDiv>
            <MorphDiv style={{ marginTop: S.XS }}>{body(props.network.helper)}</MorphDiv>
            <MorphExpand open={!!props.network.advanced && !networkOpen}>
              <div style={{ marginTop: S.L }}>{textLink(props.network.advancedLabel ?? 'Advanced: add link by hand', () => setNetworkOpen(true))}</div>
            </MorphExpand>
            <MorphExpand open={!props.network.advanced || networkOpen}><>
            {props.settingsExtra}
            {divider}
            {fieldLabel(props.network.hostnameLabel, 0)}
            <Input style={{ boxSizing: 'border-box' }} ariaLabel={props.network.hostnameLabel} value={props.network.hostname} onChange={e => props.network.onHostname(e.target.value)} />
            <MorphDiv style={{ marginTop: S.L }}>
              <Button variant="primary" size="L" label={props.network.saveLabel ?? 'Save & reconnect'} onClick={props.network.onSaveHostname} />
            </MorphDiv>
            </></MorphExpand>
          </MorphSection>

          <MorphSection style={card} aria-label="System checks">
            <MorphDiv style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L }}>
              {title('System checks')}
              {textLink(`${ready}/${props.checks.length} ready · ${checksOpen ? 'Hide' : 'Show'}`, () => setChecksOpen(!checksOpen), ready === props.checks.length ? 'success' : 'default')}
            </MorphDiv>
            <MorphExpand open={checksOpen}><HoverPillRows pillRadius={R.L} style={{ display: 'grid', gap: prox.label, marginTop: prox.group }}>
              {props.checks.map(c => checkCard(c, 'settings', !c.ok, 'secondary',
                c.ok
                  ? <span aria-hidden="true" style={{ flex: 'none', width: S.XL + S.XS, height: S.XL + S.XS, borderRadius: R.Full, background: p.Success.Surface[1], color: p.Success.Content[1], display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={S.L} weight="bold" /></span>
                  : <Circle size={S.XL + S.XS} weight="bold" color={p.Success.Content[1]} />,
                !c.ok))}
            </HoverPillRows></MorphExpand>
          </MorphSection>

          <MorphSection style={card} aria-label="Activity alerts">
            <MorphDiv style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L }}>
              {title('Activity alerts')}{label(props.webhook.status)}
            </MorphDiv>
            {body(props.webhook.body)}
            {fieldLabel('Alert link')}
            <Input style={{ boxSizing: 'border-box' }} ariaLabel="Alert link" value={props.webhook.url} placeholder="https://example.com/hook" onChange={e => props.webhook.onUrl(e.target.value)} />
            {fieldLabel('Safety key (optional)')}
            <Input style={{ boxSizing: 'border-box' }} ariaLabel="Safety key" type="password" value={props.webhook.secret} placeholder={props.webhook.secretPlaceholder ?? 'Optional'} onChange={e => props.webhook.onSecret(e.target.value)} />
            <MorphDiv style={{ marginTop: S.XS }}>{body(props.webhook.note)}</MorphDiv>
            {fieldLabel(props.webhook.appsLabel ?? 'Site filter (optional)')}
            <Input style={{ boxSizing: 'border-box' }} ariaLabel={props.webhook.appsLabel ?? 'Site filter'} value={props.webhook.apps} placeholder={props.webhook.appsPlaceholder ?? 'web.whatsapp.com, mail.google.com'} onChange={e => props.webhook.onApps(e.target.value)} />
            <MorphDiv style={{ marginTop: S.XS }}>{body(props.webhook.appsHint ?? 'Leave blank to send alerts for every allowed site.')}</MorphDiv>
            <MorphDiv style={{ display: 'flex', gap: S.M, marginTop: S.L }}>
              <MorphDiv style={{ flex: 1 }}><Button variant="primary" size="L" style={{ width: '100%' }} label="Save" onClick={props.webhook.onSave} /></MorphDiv>
              <MorphDiv style={{ flex: 1 }}><Button variant="secondary" size="L" style={{ width: '100%' }} label="Send test" onClick={props.webhook.onTest} /></MorphDiv>
            </MorphDiv>
          </MorphSection>
          <MorphPresence open={!!props.debug} collapseGap={prox.card}><MorphSection style={card} aria-label="Debug console">
            {title('Debug console')}
            {fieldLabel('Help info')}
            <MorphDiv><pre style={{ margin: 0, padding: S.L, borderRadius: R.L, background: p.Base.Surface[1], color: p.Base.Content[2], fontFamily: shadeFonts.Data, fontSize: T.Body.S.fontSize, lineHeight: T.Body.M.lineHeight, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) }}>{props.debug?.diagnostics}</pre></MorphDiv>
            <MorphDiv style={{ display: 'flex', gap: S.M, flexWrap: 'wrap', marginTop: S.L }}>
              <Button variant="secondary" state={props.debug?.copied ? 'success' : 'default'} size="M" label={props.debug?.copied ? 'Copied' : 'Copy help info'} onClick={props.debug?.onCopyDiagnostics} />
              <Button variant="secondary" size="M" label={props.debug?.checkLabel ?? ''} onClick={props.debug?.onCheck} />
            </MorphDiv>
          </MorphSection></MorphPresence>
          {props.settingsAfter}
        </>}
        </MorphPageSwap>
      </MorphDiv>
      </MorphRoot>
    </main>
  );
}
