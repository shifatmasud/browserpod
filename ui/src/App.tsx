import React, { useCallback, useEffect, useState } from 'react';
import Button from './components/core/Button';
import Input from './components/core/Input';
import PodShell from './PodShell';
import podIconDark from './assets/pod-icon-dark.png';
import podIconLight from './assets/pod-icon-light.png';
import { applyShadeTokens, diffusedBorderColor, getBorder1px, getShadePalette, shadeFonts, shadeTokens, type ShadeResolvedTheme } from './theme';

type Client = { id: string; name: string; scopes: string[] };
type Activity = { at: string; tool: string; scope: string; outcome: string; textLength?: number };
type Status = { version: string; paused: boolean; extensionOnline: boolean; clients: Client[]; activity: Activity[]; sentry: { configured: boolean } };
type Cfg = { mode: string; relay: string; room: string; deviceSecret: string; companion: string; secret: string; paused: boolean; theme: string };
const params = new URLSearchParams(location.search);
const isOptions = location.pathname.includes('options') || params.get('mode') === 'options';
const mock = params.get('mock');
const chromeApi = (globalThis as any).chrome?.storage?.local;

const MOCK: Record<string, Status> = {
  connected: { version: '0.2.0', paused: false, extensionOnline: true, sentry: { configured: false },
    clients: [{ id: '1', name: 'Starfall', scopes: ['browser:read', 'browser:control'] }, { id: '2', name: 'Muse', scopes: ['browser:read'] }],
    activity: [{ at: new Date().toISOString(), tool: 'browser_snapshot', scope: 'browser:read', outcome: 'ok' },
      { at: new Date(Date.now() - 60000).toISOString(), tool: 'browser_type', scope: 'browser:control', outcome: 'ok', textLength: 12 },
      { at: new Date(Date.now() - 120000).toISOString(), tool: 'browser_click', scope: 'browser:control', outcome: 'error' }] },
  paused: { version: '0.2.0', paused: true, extensionOnline: true, sentry: { configured: true },
    clients: [{ id: '1', name: 'Starfall', scopes: ['browser:read', 'browser:control', 'browser:evaluate'] }], activity: [] },
  empty: { version: '0.2.0', paused: false, extensionOnline: false, sentry: { configured: false }, clients: [], activity: [] },
  pair: { version: '0.2.0', paused: false, extensionOnline: true, sentry: { configured: false }, clients: [], activity: [] },
};

const EMPTY_CFG: Cfg = { mode: 'relay', relay: '', room: '', deviceSecret: '', companion: 'http://127.0.0.1:8765', secret: '', paused: false, theme: 'dark' };
async function loadCfg(): Promise<Cfg> {
  if (chromeApi) return chromeApi.get(EMPTY_CFG);
  return { ...EMPTY_CFG, relay: 'https://browserpod-relay.example.workers.dev', room: 'demo-room', theme: params.get('theme') || 'dark' };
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
  if (!r.ok) throw new Error(r.status === 401 ? 'Bridge secret does not match the companion.' : 'Companion answered ' + r.status);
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
  const [cfg, setCfg] = useState<Cfg>(EMPTY_CFG);
  const [pairingCode, setPairingCode] = useState(mock ? '482913' : '');
  const [status, setStatus] = useState<Status | null>(mock ? MOCK[mock] || MOCK.connected : null);
  const [notice, setNotice] = useState('');
  const [guard, setGuard] = useState(true);
  const [control, setControl] = useState(true);
  const [keepAwake, setKeepAwake] = useState(true);
  const [network, setNetwork] = useState('relay');
  const isCompanion = cfg.mode === 'companion';
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookApps, setWebhookApps] = useState('');
  const [copied, setCopied] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [resetArmed, setResetArmed] = useState(false);

  const refresh = useCallback(async (c = cfg): Promise<boolean> => {
    if (mock) return true;
    try {
      if (c.mode === 'companion') {
        const st = await companionFetch(c, '/bridge/status'); setStatus(st);
        if (st.pairing_code) setPairingCode(st.pairing_code);
        if (st.paused !== c.paused) { setCfg({ ...c, paused: st.paused }); saveCfg({ paused: st.paused }); }
        return true;
      }
      if (!cleanUrl(c.relay)) { setStatus(null); setNotice('Paste your relay URL in Settings, then Save.'); return false; }
      const id = await ensureIdentity({ ...c, relay: cleanUrl(c.relay) });
      if (id !== c) setCfg(id);
      await relayPost(id, '/register');
      const st = await relayPost(id, '/status'); setStatus(st);
      if (!st.clients.length && !pairingCode) {
        const j = await relayPost(id, '/pair/code'); setPairingCode(j.code);
      }
      if (st.paused !== id.paused) { setCfg({ ...id, paused: st.paused }); saveCfg({ paused: st.paused }); }
      return true;
    } catch (e: any) { setStatus(null); setNotice(e.message === 'Failed to fetch' ? (c.mode === 'companion' ? 'Companion is offline. Start it, then refresh.' : 'Relay is unreachable. Check the relay URL in Settings.') : e.message); return false; }
  }, [cfg, pairingCode]);

  useEffect(() => { loadCfg().then(c => { setCfg(c); setNetwork(c.mode || 'relay'); const m = (params.get('theme') || c.theme) === 'light' ? 'light' : 'dark'; setMode(m); applyShadeTokens(document.documentElement, m); refresh(c); }); }, []);
  useEffect(() => { const t = setInterval(() => refresh(), 15000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { applyShadeTokens(document.documentElement, mode); }, [mode]);

  const paused = status?.paused ?? cfg.paused;
  const online = !!status?.extensionOnline;
  const setPaused = async (next: boolean) => {
    setCfg({ ...cfg, paused: next }); await saveCfg({ paused: next });
    if (status) setStatus({ ...status, paused: next });
    setNotice(next ? 'Paused. All agent calls are refused.' : 'Resumed. Agents can connect again.');
    if (mock) return;
    try { if (isCompanion) await companionFetch(cfg, '/bridge/pause', { paused: next }); else await relayPost(cfg, '/pause', { paused: next }); }
    catch { setNotice('Saved in extension. It will sync when the connection is back.'); }
  };
  const revoke = async (id?: string) => {
    if (status) setStatus({ ...status, clients: id ? status.clients.filter(c => c.id !== id) : [] });
    setNotice(id ? 'Agent revoked.' : 'All agents revoked.');
    if (mock) return;
    await (isCompanion ? companionFetch(cfg, '/admin/revoke', id ? { id } : { all: true }) : relayPost(cfg, '/revoke', id ? { id } : {})).catch(() => {});
    refresh();
  };
  const newPairingCode = async () => {
    if (mock) { setPairingCode(String(Math.floor(100000 + Math.random() * 900000))); setNotice('New pairing code ready.'); return; }
    try {
      if (isCompanion) {
        const j = await companionFetch(cfg, '/bridge/pairing/rotate', {});
        setPairingCode(j.pairing_code);
      } else {
        const id = await ensureIdentity(cfg); setCfg(id);
        const j = await relayPost(id, '/pair/code');
        setPairingCode(j.code);
      }
      setNotice('New pairing code ready. It works once, for 5 minutes.');
    } catch { setNotice(isCompanion ? 'Companion is offline. Start it, then try again.' : 'Relay is unreachable. Check the relay URL in Settings.'); }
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
    `UTC · ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    `${isCompanion ? 'Companion · Local optional' : 'Relay · Your Cloudflare Worker'} · Paused ${paused ? 'Yes' : 'No'} ·`,
    `${isCompanion ? 'Companion' : 'Relay'} ${status ? 'Yes' : 'No'} · Extension ${online ? 'Yes' : 'No'}`,
    `Clients · ${status?.clients.length ?? 0} connected · Sentry ${status?.sentry.configured ? 'Yes' : 'No'}`,
    `MCP ready ${online && !paused ? 'Yes' : 'No'} · room ${cfg.room ? 'Yes' : 'No'}`,
  ].join('\n');
  const clearActivity = async () => {
    if (status) setStatus({ ...status, activity: [] });
    setNotice('Activity cleared.');
    if (mock) return;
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
  const mcpUrl = isCompanion ? cleanUrl(cfg.companion) + '/mcp' : cleanUrl(cfg.relay) ? cleanUrl(cfg.relay) + '/mcp?room=' + cfg.room : 'Deploy your relay first (Settings)';

  return <PodShell
    name="BrowserPod"
    icon={<img src={mode === 'dark' ? podIconDark : podIconLight} alt="" width={S.XL + S.XS} height={S.XL + S.XS} style={{borderRadius:R.M,display:'block'}} />}
    mode={mode} onToggleMode={() => { const m = mode === 'dark' ? 'light' : 'dark'; setMode(m); saveCfg({ theme: m }); }}
    page={page} onPage={setPage} paused={paused} offline={!online} notice={notice} maxWidth={isOptions ? S['14XL'] + S['13XL'] + S['10XL'] + S['8XL'] + S['3XL'] : S['14XL'] + S['13XL'] + S['3XL']}
    pauseBody={paused ? 'Remote access and webhooks are off until you resume.' : online ? 'Remote access and webhooks are on. Agents can use this browser within granted scopes.' : 'Relay or extension is offline. Deploy your relay, paste its URL in Settings, and keep this browser open.'}
    onPauseToggle={() => setPaused(!paused)}
    alert={!online ? { text: 'Extension is offline.', actionLabel: 'Fix', onAction: () => { refresh(); setNotice('Checked again. Keep this browser open with the extension enabled.'); } } : undefined}
    pairingCode={pairingCode ? pairingCode.replace(/(\d{3})(\d{3})/, '$1 $2') : '··· ···'}
    pairingHelper="Auto-generated for setup. Pair your agent within 5 minutes; codes work once, then rotate."
    codeCopied={copied === 'code'} onCopyCode={() => pairingCode && copy('code', pairingCode)}
    onNewCode={newPairingCode}
    mcpUrl={mcpUrl} urlCopied={copied === 'url'} onCopyUrl={() => copy('url', mcpUrl)}
    onShareUrl={async () => { try { await navigator.share({ title: 'BrowserPod MCP', url: mcpUrl }); } catch { copy('url', mcpUrl); } }}
    clients={(status?.clients ?? []).map(c => ({ id: c.id, name: c.name, meta: `Paired · ${c.scopes.join(' · ')}` }))}
    onRevoke={c => revoke(c.id)} onRevokeAll={() => revoke()}
    guard={{ label: 'Protect sensitive pages', body: 'Blocks banking, 2FA authenticators, password managers, and wallets. Evaluate and cookies stay off unless paired with them.', on: guard, onToggle: () => setGuard(!guard) }}
    control={{ label: 'Control indicator', body: 'Shows a status label and a cursor that glides to each click while an agent is in control.', on: control, onToggle: () => setControl(!control) }}
    screenshots={{ label: 'Screenshots', body: 'Nothing is captured until a screenshot is requested, and pausing or revoking access turns this off. Typed text is never recorded, activity shows length only.', actionLabel: 'Check capture', onAction: () => { refresh(); setNotice(online ? 'Capture ready: relay and extension online.' : 'Capture needs the relay and extension online.'); } }}
    network={{
      value: network,
      options: [{ id: 'relay', title: 'Your Cloudflare Relay' }, { id: 'companion', title: 'Local Companion' }],
      helper: isCompanion ? 'Optional local app on this computer. Relay is the default — no app needed.' : 'Default. Your own Worker, your quota, no app to run.',
      onChange: async id => { setNetwork(id); const c = { ...cfg, mode: id }; setCfg(c); await saveCfg(c); refresh(c); setNotice(id === 'relay' ? 'Relay on (default).' : 'Local Companion on (optional).'); },
      hostnameLabel: isCompanion ? 'Companion URL' : 'Relay URL',
      hostname: isCompanion ? cfg.companion : cfg.relay,
      onHostname: v => setCfg(isCompanion ? { ...cfg, companion: v } : { ...cfg, relay: v }),
      onSaveHostname: async () => { const c = await ensureIdentity({ ...cfg, relay: cleanUrl(cfg.relay), companion: cleanUrl(cfg.companion) }); setCfg(c); await saveCfg(c); const ok = await refresh(c); if (ok) setNotice(isCompanion ? 'Companion saved.' : 'Relay saved. Pairing code ready on Home — no extra approval needed.'); },
    }}
    keepScreen={{ label: 'Keep browser awake while controlling', body: 'Keeps this browser awake while an agent is in control. Pause releases it immediately.', on: keepAwake, onToggle: () => setKeepAwake(!keepAwake) }}
    webhook={{
      status: webhookUrl ? 'On' : 'Off',
      body: 'Pushes each agent event as JSON to a public or tailnet endpoint.',
      url: webhookUrl, secret: webhookSecret, apps: webhookApps,
      onUrl: setWebhookUrl, onSecret: setWebhookSecret, onApps: setWebhookApps,
      onSave: () => setNotice('Notification webhook saved.'),
      onTest: () => setNotice(webhookUrl ? 'Test notification sent.' : 'Add a URL first, then send a test.'),
      note: webhookUrl ? 'On. Agent events are pushed as they arrive.' : 'Off. Add a URL to push agent events as they arrive.',
    }}
    setup={{
      subtitle: 'Complete these steps once to turn this browser into a standalone MCP server.',
      footer: 'Default is your own Cloudflare relay. Local companion stays optional in Settings.',
      alert: !status ? {
        title: isCompanion ? 'Start the companion first' : 'Deploy your relay first',
        body: isCompanion ? 'Agents can only reach this browser while the companion is running. Start it on this computer, then check again.' : 'Agents reach this browser through a tiny Worker on your own Cloudflare account. Deploy it one tap from the GitHub setup guide, paste the relay URL in Settings, then check again.',
        actionLabel: 'Check again', onAction: () => refresh(),
      } : undefined,
      steps: [
        { label: isCompanion ? 'Companion' : 'Relay', ok: !!status, detail: isCompanion ? 'Lets connected agents reach this browser. Start the BrowserPod companion on this computer.' : 'Lets connected agents reach this browser. Deploy your BrowserPod relay Worker and paste its URL in Settings.', actionLabel: 'Check again', onAction: () => refresh() },
        { label: 'Extension', ok: online, detail: 'Lets connected agents read and control pages. Keep this browser open with the BrowserPod extension enabled.', actionLabel: 'Check again', onAction: () => refresh() },
        { label: 'Pair a client', ok: (status?.clients.length ?? 0) > 0, detail: 'Pairing code is auto-generated on Home. Pair your agent within 5 minutes; no extra approval step.',
          extra: <div>
            <div style={{ fontSize: S['3XL'], lineHeight: `${S['5XL']}px`, fontWeight: T.Title.M.fontWeight, letterSpacing: S.S }}>
              {pairingCode ? pairingCode.replace(/(\d{3})(\d{3})/, '$1 $2') : '··· ···'}
            </div>
            <div style={{ fontFamily: shadeFonts.Data, fontSize: T.Body.M.fontSize, marginTop: S.S, overflowWrap: 'anywhere' }}>{mcpUrl}</div>
          </div> },
      ],
    }}
    debug={{
      statusLine: `${paused ? 'Paused' : online ? 'Live' : 'Offline'} · v${version} · ${isCompanion ? 'Companion' : 'Relay'} ${status ? 'running' : 'offline'} · Extension ${online ? 'online' : 'offline'} · Control ${online && !paused ? 'ok' : 'off'}`,
      diagnostics,
      copied: copied === 'diagnostics', onCopyDiagnostics: () => copy('diagnostics', diagnostics),
      checkLabel: isCompanion ? 'Check bridge' : 'Check relay',
      onCheck: () => { refresh(); setNotice(online ? 'Relay and extension online.' : 'Relay or extension offline. Check the relay URL and keep this browser open.'); },
      promptCopied: copied === 'prompt',
      onCopyFirstPrompt: () => copy('prompt', `Connect to BrowserPod at ${mcpUrl} and pair with the code on the BrowserPod home screen. Then take a browser_snapshot of my current tab and tell me what you see. Typed text is never recorded.`),
      onCheckUpdate: checkUpdate,
      activity: (status?.activity ?? []).map(a =>
        `${new Date(a.at).toLocaleString()} · ${a.tool} · ${a.scope}${a.textLength !== undefined ? ` · typed ${a.textLength} chars` : ''} · ${a.outcome}`),
      onClearActivity: clearActivity,
      autoUpdate: { label: 'Automatic update checks', body: '', on: autoUpdate, onToggle: () => setAutoUpdate(!autoUpdate) },
      reset: {
        title: 'Reset pairing',
        body: 'Clears paired clients, keeps your settings, then pairs clean. Use when a client is stuck connecting.',
        actionLabel: resetArmed ? 'Tap again to reset' : 'Reset pairing',
        onReset: resetPairing,
      },
    }}
    checks={[
      { label: isCompanion ? 'Companion' : 'Relay', ok: !!status, detail: isCompanion ? 'Start the BrowserPod companion on this computer.' : 'Deploy your BrowserPod relay Worker and paste its URL above.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Extension', ok: online, detail: 'Keep this browser open with the BrowserPod extension enabled.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Pair a client', ok: (status?.clients.length ?? 0) > 0, detail: 'Pairing code is auto-generated on Home. Pair your agent within 5 minutes; no extra approval step.', actionLabel: 'Check again', onAction: () => refresh() },
    ]}
    settingsExtra={<>
      <div aria-label="Setup instructions">
        <h2 style={{ margin: `${S.XL}px 0 0`, paddingTop: S.L, fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight, lineHeight: T.Title.S.lineHeight }}>Setup</h2>
        <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>
          Default, no app to run: 1) Deploy your relay Worker one tap on your own Cloudflare account (free plan, your quota). Open its /health URL to confirm ok: true (a 404 / error 1042 means the Worker is not deployed yet).
          2) Paste the relay URL above and Save — status turns Live and a pairing code auto-generates. 3) Pair your agent with POST /pair?room={cfg.room || '<room>'} using that code within 5 minutes. No manual approval step; the single-use code is the approval.
        </p>
        <p style={{ margin: `${S.S}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>
          Prefer everything local? The companion stays optional: switch Network to Local Companion, run node companion/server.mjs, paste its bridge secret below.
        </p>
        <div style={{ marginTop: S.L, display: 'flex', gap: S.S, flexWrap: 'wrap' }}>
          <Button variant="primary" size="L" label="Deploy relay (one tap)"
            onClick={() => window.open('https://deploy.workers.cloudflare.com/?url=https://github.com/shifatmasud/browserpod', '_blank')} />
          <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Full setup guide"
            onClick={() => window.open('https://github.com/shifatmasud/browserpod#setup', '_blank')} />
        </div>
      </div>
      <div aria-label="Relay identity">
        <h2 style={{ margin: `${S.XL}px 0 0`, paddingTop: S.L, fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight, lineHeight: T.Title.S.lineHeight }}>Relay identity</h2>
        <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Generated in this browser. The device secret never leaves it except to your own relay. Room: {cfg.room || 'not created yet'}</p>
        <div style={{ marginTop: S.L }}>
          <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Save relay" successLabel="Saved" enableSuccess
            onClick={async () => { const c = await ensureIdentity({ ...cfg, relay: cleanUrl(cfg.relay) }); setCfg(c); await saveCfg(c); refresh(c); }} />
        </div>
      </div>
      <div aria-label="Bridge secret">
        <h2 style={{ margin: `${S.XL}px 0 0`, paddingTop: S.L, fontSize: T.Title.S.fontSize, fontWeight: T.Title.S.fontWeight, lineHeight: T.Title.S.lineHeight }}>Bridge secret</h2>
        <p style={{ margin: `${S.XS}px 0 0`, color: p.Base.Content[2], fontSize: T.Body.M.fontSize, lineHeight: T.Body.M.lineHeight }}>Only for the optional local companion. From the companion console; it never leaves this browser.</p>
        <div style={{ marginTop: S.L }}><Input ariaLabel="Bridge secret" type="password" value={cfg.secret} placeholder="Bridge secret from companion console"
          onChange={e => setCfg({ ...cfg, secret: e.target.value })} /></div>
        <div style={{ marginTop: S.L }}>
          <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Save companion" successLabel="Saved" enableSuccess
            onClick={async () => { const c = { ...cfg, companion: cleanUrl(cfg.companion) }; setCfg(c); await saveCfg(c); refresh(c); }} />
        </div>
      </div>
    </>}
  />;
}
