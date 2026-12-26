import React, { useCallback, useEffect, useState } from 'react';
import Button from './components/core/Button';
import Input from './components/core/Input';
import Toggle from './components/core/Toggle';
import PodShell, { agentSetupPrompt, agentFirstPrompt, agentPromptHint } from './PodShell';
import podIconDark from './assets/pod-icon-dark.png';
import podIconLight from './assets/pod-icon-light.png';
import { applyShadeTokens, diffusedBorderColor, getBorder1px, getShadePalette, shadeFonts, shadeTokens, type ShadeResolvedTheme } from './theme';

type Client = { id: string; name: string; scopes: string[] };
type Activity = { at: string; tool: string; scope: string; outcome: string; textLength?: number };
type Status = { version: string; paused: boolean; extensionOnline: boolean; clients: Client[]; activity: Activity[]; sentry: { configured: boolean } };
type Cfg = { mode: string; relay: string; room: string; deviceSecret: string; companion: string; secret: string; paused: boolean; theme: string; guard: boolean; control: boolean; keepAwake: boolean; autoUpdate: boolean; webhookUrl: string; webhookSecret: string; webhookApps: string };
const params = new URLSearchParams(location.search);
const isOptions = location.pathname.includes('options') || params.get('mode') === 'options';
const chromeApi = (globalThis as any).chrome?.storage?.local;
const ENTRY = 'https://browserpod.starfall.page'; // 1-tap OAuth relay entry, zero copy-paste


const EMPTY_CFG: Cfg = { mode: 'relay', relay: '', room: '', deviceSecret: '', companion: 'http://127.0.0.1:8765', secret: '', paused: false, theme: 'dark', guard: true, control: true, keepAwake: true, autoUpdate: true, webhookUrl: '', webhookSecret: '', webhookApps: '' };
async function loadCfg(): Promise<Cfg> {
  if (chromeApi) return chromeApi.get(EMPTY_CFG);
  return { ...EMPTY_CFG, theme: params.get('theme') || 'dark' };
}
const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');
async function ensureIdentity(c: Cfg): Promise<Cfg> {
  if (c.room && c.deviceSecret) return c;
  const next = { ...c, room: c.room || hex(8), deviceSecret: c.deviceSecret || hex(32) };
  if (chromeApi) await chromeApi.set({ room: next.room, deviceSecret: next.deviceSecret });
  return next;
}
const cleanUrl = (v: string) => v.trim().replace(/\/+$/, '');
async function companionFetch(c: Cfg, path: string, body?: object) {
  const r = await fetch(cleanUrl(c.companion) + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-browserpod-bridge': c.secret, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(r.status === 401 ? 'Local app key does not match. Copy it again from the app.' : 'Companion answered ' + r.status);
  return r.json();
}
async function relayPost(c: Cfg, path: string, body: object = {}) {
  const r = await fetch(cleanUrl(c.relay) + path + '?room=' + encodeURIComponent(c.room), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: c.deviceSecret, ...body }) });
  if (!r.ok) {
    let reason = '';
    try { const j = await r.json(); if (j?.error) reason = String(j.error); } catch {}
    throw new Error(reason ? `Relay answered ${r.status}: ${reason}` : 'Relay answered ' + r.status);
  }
  return r.json();
}
async function saveCfg(v: object) { if (chromeApi) await chromeApi.set(v); }

export default function App() {
  const [mode, setMode] = useState<ShadeResolvedTheme>(params.get('theme') === 'light' ? 'light' : 'dark');
  const [page, setPage] = useState(params.get('page') === 'settings' ? 'settings' : 'home');
  const [setupSkipped, setSetupSkipped] = useState(false);
  const [cfg, setCfg] = useState<Cfg>(EMPTY_CFG);
  const [pairingCode, setPairingCode] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [notice, setNotice] = useState('');
  const [guard, setGuard] = useState(true);
  const [control, setControl] = useState(true);
  const [allowControl, setAllowControl] = useState(true); // default read+write full access like DroidPod; owner can drop to read-only in Access
  const pairingScopes = allowControl ? ['browser:read', 'browser:control'] : ['browser:read'];
  const [keepAwake, setKeepAwake] = useState(true);
  const [network, setNetwork] = useState('relay');
  const isCompanion = cfg.mode === 'companion';
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookApps, setWebhookApps] = useState('');
  const [webhookSaved, setWebhookSaved] = useState('');
  const [copied, setCopied] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [resetArmed, setResetArmed] = useState(false);
  const [relayBusy, setRelayBusy] = useState(false);
  const [setupEscape, setSetupEscape] = useState(false); // secondary skip stays hidden until 1-tap fails

  const refresh = useCallback(async (c = cfg): Promise<{ ok: boolean; online: boolean }> => {
    try {
      if (c.mode === 'companion') {
        const st = await companionFetch(c, '/bridge/status'); setStatus(st);
        if (st.pairing_code) setPairingCode(st.pairing_code);
        if (st.paused !== c.paused) { setCfg({ ...c, paused: st.paused }); saveCfg({ paused: st.paused }); }
        return { ok: true, online: !!st.extensionOnline };
      }
      // No relay yet: setup card carries the one action, no duplicate banner.
      if (!cleanUrl(c.relay)) { setStatus(null); setNotice(''); return { ok: false, online: false }; }
      const id = await ensureIdentity({ ...c, relay: cleanUrl(c.relay) });
      if (id !== c) setCfg(id);
      await relayPost(id, '/register');
      const st = await relayPost(id, '/status'); setStatus(st);
      if (!st.clients.length && !pairingCode) {
        const j = await relayPost(id, '/pair/code', { scopes: pairingScopes }); setPairingCode(j.code);
      }
      if (st.paused !== id.paused) { setCfg({ ...id, paused: st.paused }); saveCfg({ paused: st.paused }); }
      return { ok: true, online: !!st.extensionOnline };
    } catch (e: any) { setStatus(null); setNotice(e.message === 'Failed to fetch' ? (c.mode === 'companion' ? 'Local app is offline. Start it, then refresh.' : 'Relay is not answering. Check the relay link in Settings.') : e.message); return { ok: false, online: false }; }
  }, [cfg, pairingCode, allowControl]);

  useEffect(() => { loadCfg().then(c => { setCfg(c); setGuard(c.guard !== false); setControl(c.control !== false); setKeepAwake(c.keepAwake !== false); setAutoUpdate(c.autoUpdate !== false); setWebhookUrl(c.webhookUrl || ''); setWebhookSecret(c.webhookSecret || ''); setWebhookApps(c.webhookApps || ''); setWebhookSaved(c.webhookUrl || ''); setNetwork(c.mode || 'relay'); const m = (params.get('theme') || c.theme) === 'light' ? 'light' : 'dark'; setMode(m); applyShadeTokens(document.documentElement, m); refresh(c); }); }, []);
  useEffect(() => { const t = setInterval(() => refresh(), 15000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { applyShadeTokens(document.documentElement, mode); }, [mode]);

  const paused = status?.paused ?? cfg.paused;
  const online = !!status?.extensionOnline;
  const setPaused = async (next: boolean) => {
    setCfg({ ...cfg, paused: next }); await saveCfg({ paused: next });
    if (status) setStatus({ ...status, paused: next });
    setNotice(next ? 'Paused. All agent calls are refused.' : 'Resumed. Agents can connect again.');
    try { if (isCompanion) await companionFetch(cfg, '/bridge/pause', { paused: next }); else await relayPost(cfg, '/pause', { paused: next }); }
    catch { setNotice('Saved in extension. It will sync when the connection is back.'); }
  };
  const revoke = async (id?: string) => {
    if (status) setStatus({ ...status, clients: id ? status.clients.filter(c => c.id !== id) : [] });
    setNotice(id ? 'Agent revoked.' : 'All agents revoked.');
    await (isCompanion ? companionFetch(cfg, '/admin/revoke', id ? { id } : { all: true }) : relayPost(cfg, '/revoke', id ? { id } : {})).catch(() => {});
    refresh();
  };
  const newPairingCode = async () => {
    try {
      if (isCompanion) {
        const j = await companionFetch(cfg, '/bridge/pairing/rotate', { scopes: pairingScopes });
        setPairingCode(j.pairing_code);
      } else {
        const id = await ensureIdentity(cfg); setCfg(id);
        const j = await relayPost(id, '/pair/code', { scopes: pairingScopes });
        setPairingCode(j.code);
      }
      setNotice('New pairing code ready. It works once, for 5 minutes.');
    } catch { setNotice(isCompanion ? 'Local app is offline. Start it, then try again.' : 'Relay is not answering. Check the relay link in Settings.'); }
  };
  const checkUpdate = async () => {
    setNotice('Checking for updates…');
    try { const r = await fetch('https://api.github.com/repos/shifatmasud/browserpod/releases/latest');
      const j = await r.json(); const latest = String(j.tag_name || '').replace(/^v/, '');
      setNotice(latest && latest !== (status?.version || '0.1.0') ? `Update ${latest} is available.` : 'You are on the latest release.');
    } catch { setNotice('Could not check for updates.'); }
  };
  const copy = async (key: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(''), 2000); }
    catch { setNotice('Could not copy. Select it and copy by hand.'); }
  };

  const version = status?.version || '0.2.0';
  const diagnostics = [
    `BrowserPod ${version} · Chrome extension`,
    `${isCompanion ? 'Local app' : 'Relay'}: ${status ? 'working' : 'offline'} · Extension: ${online ? 'working' : 'offline'}`,
    `Paused: ${paused ? 'yes' : 'no'} · Agents paired: ${status?.clients.length ?? 0}`,
    `Agent access: ${online && !paused ? 'ready' : 'not ready'}`,
    `Error reports: ${status?.sentry.configured ? 'on' : 'off'}`,
    `Checked: ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`,
  ].join('\n');
  const clearActivity = async () => {
    if (status) setStatus({ ...status, activity: [] });
    setNotice('Activity cleared.');
    await (isCompanion ? companionFetch(cfg, '/bridge/activity/clear', {}) : relayPost(cfg, '/activity/clear')).catch(() => {});
    refresh();
  };
  const resetPairing = async () => {
    if (!resetArmed) { setResetArmed(true); setNotice('Tap Reset pairing again to clear paired clients.'); return; }
    setResetArmed(false);
    await revoke();
    setPairingCode('');
    setNotice('Pairing reset. Pair a client clean with a new code.');
  };
  const p = getShadePalette(mode);
  const S = shadeTokens.Space, R = shadeTokens.Radius, T = shadeTokens.Type.Readable;
  const card: React.CSSProperties = { background: p.Base.Surface[2], borderRadius: R.XL, padding: S.XL, ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) };
  const hasMcpUrl = isCompanion ? !!cleanUrl(cfg.companion) : !!(cleanUrl(cfg.relay) && cfg.room);
  const mcpUrl = isCompanion ? cleanUrl(cfg.companion) + '/mcp' : hasMcpUrl ? cleanUrl(cfg.relay) + '/mcp?room=' + cfg.room : '—';
  const needRelayFirst = () => { setPage('home'); setSetupSkipped(false); setNotice(isCompanion ? 'Start the local app and Save its link in Network first.' : 'Add your free relay first: one tap, approve in Cloudflare, done.'); };

  const saveNetwork = async () => { const c = await ensureIdentity({ ...cfg, relay: cleanUrl(cfg.relay), companion: cleanUrl(cfg.companion) }); setCfg(c); await saveCfg(c); const { ok } = await refresh(c); if (ok) setNotice(isCompanion ? 'Connected. Go to Home for your pairing code.' : 'Relay connected. Your pairing code is below.'); };
  // 1 tap, zero copy-paste: entry worker provisions the relay into the
  // user's own Cloudflare account via OAuth; extension polls the one-time
  // result with its secret nonce and auto-saves. Manual link stays in Settings.
  const addFreeRelay = async () => {
    if (relayBusy) return;
    setRelayBusy(true);
    const nonce = hex(32);
    window.open(`${ENTRY}/start?nonce=${nonce}`, '_blank');
    setNotice('Approve in Cloudflare. This card connects itself — nothing to copy.');
    try {
      let unreachable = 0;
      for (let i = 0; i < 150; i++) {
        await new Promise(r => setTimeout(r, 2000));
        const r = await fetch(`${ENTRY}/result?nonce=${nonce}`).catch(() => null);
        // Entry answers 202 while pending. Anything else 3x in a row
        // means the entry is down: fail fast, reveal the manual path
        // instead of spinning for 5 minutes.
        if (!r || (r.status !== 202 && !r.ok)) {
          if (++unreachable >= 3) { setSetupEscape(true); setNotice('Relay setup is not answering right now. Try again in a bit, or add a relay link by hand in Settings.'); return; }
          continue;
        }
        unreachable = 0;
        if (!r.ok) continue;
        const j = await r.json().catch(() => null);
        if (!j?.relayUrl) continue;
        const c = await ensureIdentity({ ...cfg, mode: 'relay', relay: cleanUrl(j.relayUrl) });
        setCfg(c); await saveCfg(c);
        const { ok } = await refresh(c);
        setNotice(ok ? 'Relay connected. Your pairing code is below.' : 'Relay added. Keep this browser open — it will connect itself.');
        return;
      }
      setSetupEscape(true);
      setNotice('Relay setup did not finish. Tap Add free relay again, or add a relay link by hand in Settings.');
    } finally { setRelayBusy(false); }
  };
  const relaySetup = <div>
    <Button variant="primary" size="L" label={relayBusy ? 'Connecting your relay…' : 'Add free relay (one tap)'} disabled={relayBusy} onClick={addFreeRelay} />
    <p style={{ margin: `${S.S}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Your free relay is made on your own Cloudflare account. Nothing to copy or paste.</p>
  </div>;
  return <PodShell
    name="BrowserPod"
    icon={<img src={mode === 'dark' ? podIconDark : podIconLight} alt="" width={S.XL + S.XS} height={S.XL + S.XS} style={{borderRadius:R.M,display:'block'}} />}
    mode={mode} onToggleMode={() => { const m = mode === 'dark' ? 'light' : 'dark'; setMode(m); saveCfg({ theme: m }); }}
    page={page} onPage={setPage} paused={paused} offline={!online} notice={notice} maxWidth={isOptions ? S['14XL'] + S['13XL'] + S['10XL'] + S['8XL'] + S['3XL'] : S['14XL'] + S['13XL'] + S['3XL']}
    pauseBody={paused ? 'Your agent cannot use this browser until you resume.' : online ? 'Your agent can use this browser with the access you gave it.' : 'Not connected yet. Add your free relay on the setup card below.'}
    onPauseToggle={() => setPaused(!paused)}
    alert={!online && setupSkipped ? { text: 'Not connected yet.', actionLabel: 'Fix', onAction: async () => { const { online: freshOnline } = await refresh(); setNotice(freshOnline ? 'Connected now.' : 'Still not connected. Finish setup on Home: add your free relay, then pair.'); } } : undefined}
    pairingCode={pairingCode ? pairingCode.replace(/(\d{3})(\d{3})/, '$1 $2') : '··· ···'}
    pairingHelper={allowControl ? "This code lets your agent read and control pages. Give it within 5 minutes. Each code works once." : "This code is read-only: your agent can see pages but cannot click or type. Give it within 5 minutes. Each code works once."}
    codeCopied={copied === 'code'} onCopyCode={() => pairingCode ? copy('code', pairingCode) : needRelayFirst()}
    onNewCode={newPairingCode}
    accessExtra={<div style={{ display: 'flex', gap: S.M, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <div><div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>Next code access</div><p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>{allowControl ? 'Read + write (full access, default): your agent can click and type.' : 'Read only: your agent can see pages, not click or type.'}</p></div>
      <Button variant="secondary" size="M" customFill={p.Base.Surface[1]} label={allowControl ? 'Make next code read-only' : 'Allow control on next code'}
        onClick={() => { setAllowControl(!allowControl); setNotice(!allowControl ? 'Tap New code, then give that code to your agent. It will be able to click and type.' : 'Next code will be read-only. Tap New code to mint it.'); }} />
    </div>}
    mcpUrl={mcpUrl} urlCopied={copied === 'url'} onCopyUrl={() => hasMcpUrl ? copy('url', mcpUrl) : needRelayFirst()}
    onShareUrl={async () => { if (!hasMcpUrl) { needRelayFirst(); return; } try { await navigator.share({ title: 'BrowserPod MCP', url: mcpUrl }); } catch { copy('url', mcpUrl); } }}
    agentPrompt={{
      hint: agentPromptHint((status?.clients.length ?? 0) > 0, false),
      label: (status?.clients.length ?? 0) > 0 ? 'Copy first prompt' : 'Copy setup prompt',
      copied: copied === 'prompt',
      onCopy: () => (status?.clients.length ?? 0) === 0 && !hasMcpUrl ? needRelayFirst() : copy('prompt', (status?.clients.length ?? 0) > 0
        ? agentFirstPrompt({ device: 'my browser', pod: 'BrowserPod', statusTool: 'browser_status', demo: 'current tab snapshot' })
        : agentSetupPrompt({ device: 'my browser', pod: 'BrowserPod', url: mcpUrl, pairUrl: mcpUrl.replace('/mcp', '/pair'), scopes: pairingScopes.join(' '), statusTool: 'browser_status' })),
    }}
    clients={(status?.clients ?? []).map(c => ({ id: c.id, name: c.name, meta: `Paired · ${c.scopes.join(' · ')}` }))}
    onRevoke={c => revoke(c.id)} onRevokeAll={() => revoke()}
    guard={{ label: 'Protect sensitive pages', body: 'Blocks banking, login codes, password managers, and wallets. Extra access stays off unless you allow it.', on: guard, onToggle: () => { const v = !guard; setGuard(v); saveCfg({ guard: v }); } }}
    control={{ label: 'Control indicator', body: 'Shows a badge on the BrowserPod icon while an agent is in control.', on: control, onToggle: () => { const v = !control; setControl(v); saveCfg({ control: v }); } }}
    screenshots={{ label: 'Screenshots', body: 'Nothing is captured until your agent asks. Pausing turns this off. Typed text is never saved.', actionLabel: isCompanion ? 'Check local app' : 'Check relay', onAction: async () => { const { online: freshOnline } = await refresh(); setNotice(freshOnline ? 'Ready: relay and extension online. Screenshots happen only when your agent asks.' : 'Not ready yet. Screenshots need the relay and extension online.'); } }}
    network={{
      value: network,
      options: [{ id: 'relay', title: 'Cloudflare Relay' }, { id: 'companion', title: 'Local Companion' }],
      helper: isCompanion ? 'Your agent reaches this browser through an app on this computer. Use this if you do not want a relay.' : 'Recommended. No app to install. Your agent reaches this browser through a free relay.',
      onChange: async id => { setNetwork(id); const c = { ...cfg, mode: id }; setCfg(c); await saveCfg(c); refresh(c); setNotice(id === 'relay' ? 'Relay on (default).' : 'Local Companion on (optional).'); },
      hostnameLabel: isCompanion ? 'Local app link' : 'Relay link',
      hostname: isCompanion ? cfg.companion : cfg.relay,
      onHostname: v => setCfg(isCompanion ? { ...cfg, companion: v } : { ...cfg, relay: v }),
      saveLabel: status ? 'Save & reconnect' : 'Save & connect',
      onSaveHostname: saveNetwork,
      advanced: !isCompanion, advancedLabel: 'Advanced: add relay link by hand',
    }}
    keepScreen={{ label: 'Keep browser awake while controlling', body: 'Keeps this browser awake while an agent is in control. Pause releases it immediately.', on: keepAwake, onToggle: () => { const v = !keepAwake; setKeepAwake(v); saveCfg({ keepAwake: v }); } }}
    webhook={{
      status: webhookSaved ? 'On' : 'Off',
      body: 'Optional. Send each agent action to a link you choose, for example a chat webhook. Leave the link empty and Save to keep alerts off.',
      url: webhookUrl, secret: webhookSecret, apps: webhookApps,
      onUrl: setWebhookUrl, onSecret: setWebhookSecret, onApps: setWebhookApps,
      note: 'Your link can use this key to check an alert really came from BrowserPod.',
      appsLabel: 'Tool filter (optional)', appsPlaceholder: 'browser_click, browser_type',
      appsHint: 'Leave blank to send alerts for every tool.',
      onSave: () => { const u = webhookUrl.trim(); setWebhookSaved(u); saveCfg({ webhookUrl: u, webhookSecret, webhookApps }); setNotice(u ? 'Activity alerts on. Send a test to check your link.' : 'Activity alerts off.'); },
      onTest: async () => { if (!webhookSaved) { setNotice('Add an alert link and Save first. Then send a test.'); return; } try { const r = await fetch(webhookSaved, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(webhookSecret ? { 'x-browserpod-secret': webhookSecret } : {}) }, body: JSON.stringify({ tool: 'test', outcome: 'ok', at: new Date().toISOString() }) }); setNotice(r.ok ? 'Test alert sent to your link.' : 'Your link answered ' + r.status + '. Check it and Save again.'); } catch { setNotice('Could not reach your alert link. Check it and Save again.'); } },
    }}
    setup={setupSkipped ? undefined : {
      intro: 'Do these steps once. Then your agent can use this browser. Default is your free Cloudflare relay; the local app stays optional in Settings.',
      // One primary action only. No duplicate warning banner, and the
      // skip link appears only if 1-tap setup actually fails.
      canSkip: isCompanion || setupEscape, onContinue: () => setSetupSkipped(true),
    }}
    debug={{
      diagnostics,
      copied: copied === 'diagnostics', onCopyDiagnostics: () => copy('diagnostics', diagnostics),
      checkLabel: isCompanion ? 'Test local app' : 'Test relay',
      onCheck: async () => { const { online: freshOnline } = await refresh(); setNotice(freshOnline ? (isCompanion ? 'Local app and extension are working.' : 'Relay and extension are working.') : (isCompanion ? 'Local app or extension is offline. Start the app and keep this browser open.' : 'Relay or extension is offline. Check the relay link and keep this browser open.')); },
    }}
    settingsAfter={<>
      <section style={card} aria-label="Recent activity">
        <div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>Recent activity</div>
        <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>{`${paused ? 'Paused' : online ? 'Live' : 'Offline'} \u00b7 v${version} \u00b7 ${isCompanion ? 'Companion' : 'Relay'} ${status ? 'running' : 'offline'} \u00b7 Extension ${online ? 'online' : 'offline'}`}</p>
        <div style={{ display: 'grid', gap: S.S, marginTop: S.L }}>
          {((status?.activity ?? []).length ? (status?.activity ?? []).map(x => `${new Date(x.at).toLocaleString()} \u00b7 ${x.tool} \u00b7 ${x.scope}${x.textLength !== undefined ? ` \u00b7 typed ${x.textLength} chars` : ''} \u00b7 ${x.outcome}`) : ['No tool calls yet.']).map((line, i) => (
            <div key={i} style={{ color: p.Base.Content[2], fontSize: T.Body.S.fontSize, lineHeight: T.Body.M.lineHeight, overflowWrap: 'anywhere' }}>{line}</div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: S.M, flexWrap: 'wrap', marginTop: S.L }}>
          <Button variant="destructive" size="M" label="Clear activity" onClick={clearActivity} />
          <Button variant="secondary" size="M" customFill={p.Base.Surface[1]} label="Check update" onClick={checkUpdate} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: S.L, marginTop: S.L }}>
          <div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>Automatic update checks</div>
          <Toggle ariaLabel="Automatic update checks" on={autoUpdate} onToggle={() => { const v = !autoUpdate; setAutoUpdate(v); saveCfg({ autoUpdate: v }); }} />
        </div>
      </section>
      <section style={card} aria-label="Reset pairing">
        <div style={{ fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight }}>Reset pairing</div>
        <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Remove every paired agent. Your settings stay. Pair again with a new code from Home. Use this when an agent is stuck connecting.</p>
        <div style={{ marginTop: S.L }}>
          <Button variant="destructive" size="M" label={resetArmed ? 'Tap again to reset' : 'Reset pairing'} onClick={resetPairing} />
        </div>
      </section>
    </>}
    // Two steps only: Relay + Pair. No Extension step — this UI runs
    // inside the extension, so it can never be a user action; whether
    // the background is connected is already the Relay step's state.
    checks={[
      { label: isCompanion ? 'Companion' : 'Relay', ok: !!status, detail: isCompanion ? 'Start the local app on this computer, then Save in Network.' : 'One tap: approve in Cloudflare, relay connects itself.', extra: isCompanion ? undefined : relaySetup },
      { label: 'Pair a client', ok: (status?.clients.length ?? 0) > 0, detail: 'Your code is ready below. Give it to your agent within 5 minutes.',
        extra: <div>
          <div style={{ fontSize: S['3XL'], lineHeight: `${S['5XL']}px`, fontWeight: T.Title.M.fontWeight, letterSpacing: S.S }}>{pairingCode ? pairingCode.replace(/(\d{3})(\d{3})/, '$1 $2') : '\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7'}</div>
          <div style={{ fontFamily: shadeFonts.Data, fontSize: T.Body.M.fontSize, marginTop: S.S, overflowWrap: 'anywhere' }}>{mcpUrl}</div>
        </div> },
    ]}
    settingsExtra={
      <div aria-label="Setup instructions">
        <h2 style={{ margin: `${S.L}px 0 0`, fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight, lineHeight: T.Title.S.lineHeight }}>Setup</h2>
        {isCompanion ? <>
          <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>1. Start the local app on this computer.</p>
          <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>2. Paste its link and key below, then {status ? 'Save & reconnect' : 'Save & connect'}.</p>
          <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>3. Go to Home. Give your agent the pairing code there within 5 minutes.</p>
          <div style={{ marginTop: S.L }}>
            <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Full setup guide"
              onClick={() => window.open('https://github.com/shifatmasud/browserpod#setup', '_blank')} />
          </div>
        </> : <>
          <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Relay setup lives on the Home setup card — one Add free relay button there. Here you can change the relay link above and Save.</p>
          <div style={{ marginTop: S.L }}>
            <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Full setup guide"
              onClick={() => window.open('https://github.com/shifatmasud/browserpod#setup', '_blank')} />
          </div>
        </>}
        {isCompanion ? (
      <div aria-label="Local app key">
        <div style={{ margin: `${S.L}px 0 ${S.S}px`, color: p.Base.Content[2], fontSize: T.Label.L.fontSize, fontWeight: T.Label.L.fontWeight, lineHeight: T.Label.L.lineHeight }}>Local app key</div>
        <Input ariaLabel="Local app key" type="password" value={cfg.secret} placeholder="Paste local app key"
          onChange={e => setCfg({ ...cfg, secret: e.target.value })} />
        <p style={{ margin: `${S.S}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Copy this key from the local app. It stays on this computer.</p>
      </div>
    ) : (
      <p style={{ margin: `${S.S}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Saving also makes a private key for this browser and stores it here, so your relay knows this browser is yours. There is nothing else to copy.</p>
    )}
      </div>
    }

  />;
}
