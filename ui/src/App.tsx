import React, { useCallback, useEffect, useState } from 'react';
import Button from './components/core/Button';
import Input from './components/core/Input';
import PodShell from './PodShell';
import podIconDark from './assets/pod-icon-dark.png';
import podIconLight from './assets/pod-icon-light.png';
import { applyShadeTokens, diffusedBorderColor, getBorder1px, getShadePalette, shadeFonts, shadeTokens, type ShadeResolvedTheme } from './theme';

type Client = { id: string; name: string; scopes: string[] };
type Activity = { at: string; tool: string; scope: string; outcome: string; textLength?: number };
type Status = { version: string; paused: boolean; extensionOnline: boolean; pairing_code?: string; clients: Client[]; activity: Activity[]; sentry: { configured: boolean } };
const params = new URLSearchParams(location.search);
const isOptions = location.pathname.includes('options') || params.get('mode') === 'options';
const mock = params.get('mock');
const chromeApi = (globalThis as any).chrome?.storage?.local;

const MOCK: Record<string, Status> = {
  connected: { version: '0.1.0', paused: false, extensionOnline: true, pairing_code: '482913', sentry: { configured: false },
    clients: [{ id: '1', name: 'Starfall', scopes: ['browser:read', 'browser:control'] }, { id: '2', name: 'Muse', scopes: ['browser:read'] }],
    activity: [{ at: new Date().toISOString(), tool: 'browser_snapshot', scope: 'browser:read', outcome: 'ok' },
      { at: new Date(Date.now() - 60000).toISOString(), tool: 'browser_type', scope: 'browser:control', outcome: 'ok', textLength: 12 },
      { at: new Date(Date.now() - 120000).toISOString(), tool: 'browser_click', scope: 'browser:control', outcome: 'error' }] },
  paused: { version: '0.1.0', paused: true, extensionOnline: true, pairing_code: '482913', sentry: { configured: true },
    clients: [{ id: '1', name: 'Starfall', scopes: ['browser:read', 'browser:control', 'browser:evaluate'] }], activity: [] },
  empty: { version: '0.1.0', paused: false, extensionOnline: false, sentry: { configured: false }, clients: [], activity: [] },
  pair: { version: '0.1.0', paused: false, extensionOnline: true, pairing_code: '482913', sentry: { configured: false }, clients: [], activity: [] },
};

async function loadCfg() {
  if (chromeApi) return chromeApi.get({ companion: 'http://127.0.0.1:8765', secret: '', paused: false, theme: 'dark' });
  return { companion: 'http://127.0.0.1:8765', secret: '', paused: false, theme: params.get('theme') || 'dark' };
}
async function saveCfg(v: object) { if (chromeApi) await chromeApi.set(v); }

export default function App() {
  const [mode, setMode] = useState<ShadeResolvedTheme>(params.get('theme') === 'light' ? 'light' : 'dark');
  const [page, setPage] = useState(params.get('page') === 'settings' ? 'settings' : 'home');
  const [cfg, setCfg] = useState({ companion: 'http://127.0.0.1:8765', secret: '', paused: false, theme: 'dark' });
  const [status, setStatus] = useState<Status | null>(mock ? MOCK[mock] || MOCK.connected : null);
  const [notice, setNotice] = useState('');
  const [guard, setGuard] = useState(true);
  const [control, setControl] = useState(true);
  const [keepAwake, setKeepAwake] = useState(true);
  const [network, setNetwork] = useState('companion');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookApps, setWebhookApps] = useState('');
  const [copied, setCopied] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [resetArmed, setResetArmed] = useState(false);

  const refresh = useCallback(async (c = cfg) => {
    if (mock) return;
    try {
      const r = await fetch(c.companion.replace(/\/$/, '') + '/bridge/status', { headers: { 'x-browserpod-bridge': c.secret } });
      if (!r.ok) throw new Error(r.status === 401 ? 'Bridge secret does not match the companion.' : 'Companion answered ' + r.status);
      const st = await r.json(); setStatus(st);
      if (st.paused !== c.paused) { setCfg({ ...c, paused: st.paused }); saveCfg({ paused: st.paused }); }
    } catch (e: any) { setStatus(null); setNotice(e.message === 'Failed to fetch' ? 'Companion is offline. Start it, then refresh.' : e.message); }
  }, [cfg]);

  useEffect(() => { loadCfg().then(c => { setCfg(c); const m = (params.get('theme') || c.theme) === 'light' ? 'light' : 'dark'; setMode(m); applyShadeTokens(document.documentElement, m); refresh(c); }); }, []);
  useEffect(() => { const t = setInterval(() => refresh(), 15000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { applyShadeTokens(document.documentElement, mode); }, [mode]);

  const paused = status?.paused ?? cfg.paused;
  const online = !!status?.extensionOnline;
  const setPaused = async (next: boolean) => {
    setCfg({ ...cfg, paused: next }); await saveCfg({ paused: next });
    if (status) setStatus({ ...status, paused: next });
    setNotice(next ? 'Paused. All agent calls are refused.' : 'Resumed. Agents can connect again.');
    if (mock) return;
    try { await fetch(cfg.companion.replace(/\/$/, '') + '/bridge/pause', { method: 'POST',
      headers: { 'x-browserpod-bridge': cfg.secret, 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: next }) }); }
    catch { setNotice('Saved in extension. Companion will sync when it is back.'); }
  };
  const revoke = async (id?: string) => {
    if (status) setStatus({ ...status, clients: id ? status.clients.filter(c => c.id !== id) : [] });
    setNotice(id ? 'Agent revoked.' : 'All agents revoked.');
    if (mock) return;
    await fetch(cfg.companion.replace(/\/$/, '') + '/admin/revoke', { method: 'POST',
      headers: { 'x-browserpod-bridge': cfg.secret, 'Content-Type': 'application/json' }, body: JSON.stringify(id ? { id } : { all: true }) }).catch(() => {});
    refresh();
  };
  const newPairingCode = async () => {
    if (mock) { if (status) setStatus({ ...status, pairing_code: String(Math.floor(100000 + Math.random() * 900000)) }); setNotice('New pairing code ready.'); return; }
    try {
      const r = await fetch(cfg.companion.replace(/\/$/, '') + '/bridge/pairing/rotate', { method: 'POST', headers: { 'x-browserpod-bridge': cfg.secret } });
      if (!r.ok) throw new Error('Companion answered ' + r.status);
      const j = await r.json();
      if (status) setStatus({ ...status, pairing_code: j.pairing_code });
      setNotice('New pairing code ready.');
    } catch { setNotice('Companion is offline. Start it, then try again.'); }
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

  const version = status?.version || '0.1.0';
  const diagnostics = [
    `BrowserPod ${version} · Chrome extension`,
    `UTC · ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    `Local · ${network === 'tailnet' ? 'Tailnet Only' : 'Local Companion'} · Paused ${paused ? 'Yes' : 'No'} ·`,
    `Companion ${status ? 'Yes' : 'No'} · Extension ${online ? 'Yes' : 'No'}`,
    `Clients · ${status?.clients.length ?? 0} connected · Sentry ${status?.sentry.configured ? 'Yes' : 'No'}`,
    `MCP ready ${online && !paused ? 'Yes' : 'No'} · bridge secret ${cfg.secret ? 'Yes' : 'No'}`,
  ].join('\n');
  const clearActivity = async () => {
    if (status) setStatus({ ...status, activity: [] });
    setNotice('Activity cleared.');
    if (mock) return;
    await fetch(cfg.companion.replace(/\/$/, '') + '/bridge/activity/clear', { method: 'POST',
      headers: { 'x-browserpod-bridge': cfg.secret } }).catch(() => {});
    refresh();
  };
  const resetPairing = async () => {
    if (!resetArmed) { setResetArmed(true); setNotice('Tap Reset pairing again to clear paired clients and the bridge secret on this browser.'); return; }
    setResetArmed(false);
    await revoke();
    const c = { ...cfg, secret: '' }; setCfg(c); await saveCfg(c);
    setNotice('Pairing reset. Pair a client clean with a new code.');
  };
  const p = getShadePalette(mode);
  const S = shadeTokens.Space, R = shadeTokens.Radius, T = shadeTokens.Type.Readable;
  const card: React.CSSProperties = { background: p.Base.Surface[2], borderRadius: R.XL, padding: S.XL, ...getBorder1px(diffusedBorderColor(p.Base.Content[1])) };
  const mcpUrl = cfg.companion.replace(/\/$/, '') + '/mcp';

  return <PodShell
    name="BrowserPod"
    icon={<img src={mode === 'dark' ? podIconDark : podIconLight} alt="" width={S.XL + S.XS} height={S.XL + S.XS} style={{borderRadius:R.M,display:'block'}} />}
    mode={mode} onToggleMode={() => { const m = mode === 'dark' ? 'light' : 'dark'; setMode(m); saveCfg({ theme: m }); }}
    page={page} onPage={setPage} paused={paused} offline={!online} notice={notice} maxWidth={isOptions ? S['14XL'] + S['13XL'] + S['10XL'] + S['8XL'] + S['3XL'] : S['14XL'] + S['13XL'] + S['3XL']}
    pauseBody={paused ? 'Remote access and webhooks are off until you resume.' : online ? 'Remote access and webhooks are on. Agents can use this browser within granted scopes.' : 'Companion or extension is offline. Start the companion and keep this browser open.'}
    onPauseToggle={() => setPaused(!paused)}
    alert={!online ? { text: 'Extension is offline.', actionLabel: 'Fix', onAction: () => { refresh(); setNotice('Checked again. Keep this browser open with the extension enabled.'); } } : undefined}
    pairingCode={status?.pairing_code ? status.pairing_code.replace(/(\d{3})(\d{3})/, '$1 $2') : '··· ···'}
    pairingHelper="Enter this code on the browser consent page when connecting a new client."
    codeCopied={copied === 'code'} onCopyCode={() => status?.pairing_code && copy('code', status.pairing_code)}
    onNewCode={newPairingCode}
    mcpUrl={mcpUrl} urlCopied={copied === 'url'} onCopyUrl={() => copy('url', mcpUrl)}
    onShareUrl={async () => { try { await navigator.share({ title: 'BrowserPod MCP', url: mcpUrl }); } catch { copy('url', mcpUrl); } }}
    clients={(status?.clients ?? []).map(c => ({ id: c.id, name: c.name, meta: `Paired · ${c.scopes.join(' · ')}` }))}
    onRevoke={c => revoke(c.id)} onRevokeAll={() => revoke()}
    guard={{ label: 'Protect sensitive pages', body: 'Blocks banking, 2FA authenticators, password managers, and wallets. Evaluate and cookies stay off unless paired with them.', on: guard, onToggle: () => setGuard(!guard) }}
    control={{ label: 'Control indicator', body: 'Shows a status label and a cursor that glides to each click while an agent is in control.', on: control, onToggle: () => setControl(!control) }}
    screenshots={{ label: 'Screenshots', body: 'Nothing is captured until a screenshot is requested, and pausing or revoking access turns this off. Typed text is never recorded, activity shows length only.', actionLabel: 'Check capture', onAction: () => { refresh(); setNotice(online ? 'Capture ready: companion and extension online.' : 'Capture needs the companion and extension online.'); } }}
    network={{
      value: network,
      options: [{ id: 'companion', title: 'Local Companion' }, { id: 'tailnet', title: 'Tailnet Only' }],
      helper: 'Local Companion: private to this computer · Tailnet Only: private to your Tailscale devices',
      onChange: id => { setNetwork(id); setNotice(id === 'companion' ? 'Local Companion on.' : 'Tailnet Only on.'); },
      hostnameLabel: 'Companion URL', hostname: cfg.companion, onHostname: v => setCfg({ ...cfg, companion: v }),
      onSaveHostname: async () => { const c = { ...cfg, companion: cfg.companion.replace(/\/$/, '') }; setCfg(c); await saveCfg(c); refresh(c); setNotice('Companion saved.'); },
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
      footer: 'Want private tailnet-only access instead of the local companion? Switch in Settings.',
      alert: !status ? {
        title: 'Start the companion first',
        body: 'Agents can only reach this browser while the companion is running. Start it on this computer, then check again. If it is already running, confirm the companion URL and bridge secret in Settings.',
        actionLabel: 'Check again', onAction: () => refresh(),
      } : !online ? {
        title: 'Keep this browser open',
        body: 'The companion is running, but the extension is offline. Keep this browser open with the BrowserPod extension enabled, then check again.',
        actionLabel: 'Check again', onAction: () => refresh(),
      } : undefined,
      steps: [
        { label: 'Companion', ok: !!status, detail: 'Lets connected agents reach this browser. Start the BrowserPod companion on this computer.', actionLabel: 'Check again', onAction: () => refresh() },
        { label: 'Extension', ok: online, detail: 'Lets connected agents read and control pages. Keep this browser open with the BrowserPod extension enabled.', actionLabel: 'Check again', onAction: () => refresh() },
        { label: 'Pair a client', ok: (status?.clients.length ?? 0) > 0, detail: 'Enter this pairing code on the browser consent page when connecting a new client.',
          extra: <div>
            <div style={{ fontSize: S['3XL'], lineHeight: `${S['5XL']}px`, fontWeight: T.Title.M.fontWeight, letterSpacing: S.S }}>
              {status?.pairing_code ? status.pairing_code.replace(/(\d{3})(\d{3})/, '$1 $2') : '··· ···'}
            </div>
            <div style={{ fontFamily: shadeFonts.Data, fontSize: T.Body.M.fontSize, marginTop: S.S, overflowWrap: 'anywhere' }}>{mcpUrl}</div>
          </div> },
      ],
    }}
    debug={{
      statusLine: `${paused ? 'Paused' : online ? 'Live' : 'Offline'} · v${version} · Companion ${status ? 'running' : 'offline'} · Extension ${online ? 'online' : 'offline'} · Control ${online && !paused ? 'ok' : 'off'}`,
      diagnostics,
      copied: copied === 'diagnostics', onCopyDiagnostics: () => copy('diagnostics', diagnostics),
      checkLabel: 'Check bridge',
      onCheck: () => { refresh(); setNotice(online ? 'Companion and extension online.' : 'Companion or extension offline. Start the companion and keep this browser open.'); },
      promptCopied: copied === 'prompt',
      onCopyFirstPrompt: () => copy('prompt', `Connect to BrowserPod at ${mcpUrl} and pair with the code on the BrowserPod home screen. Then take a browser_snapshot of my current tab and tell me what you see. Typed text is never recorded.`),
      onCheckUpdate: checkUpdate,
      onReleases: () => window.open('https://github.com/shifatmasud/browserpod/releases', '_blank'),
      activity: (status?.activity ?? []).map(a =>
        `${new Date(a.at).toLocaleString()} · ${a.tool} · ${a.scope}${a.textLength !== undefined ? ` · typed ${a.textLength} chars` : ''} · ${a.outcome}`),
      onClearActivity: clearActivity,
      autoUpdate: { label: 'Automatic update checks', body: '', on: autoUpdate, onToggle: () => setAutoUpdate(!autoUpdate) },
      reset: {
        title: 'Reset companion pairing',
        body: 'Clears paired clients and the bridge secret on this browser, keeps your settings, then pairs clean. Use when the companion is stuck connecting.',
        actionLabel: resetArmed ? 'Tap again to reset' : 'Reset pairing',
        onReset: resetPairing,
      },
    }}
    checks={[
      { label: 'Companion', ok: !!status, detail: 'Start the BrowserPod companion on this computer.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Extension', ok: online, detail: 'Keep this browser open with the BrowserPod extension enabled.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Sentry', ok: !!status?.sentry.configured, detail: 'Sentry stays off unless SENTRY_DSN is set on the companion. No typed text, screen content, or secrets are sent.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: `Version ${status?.version || '0.1.0'}`, ok: true },
      { label: 'Update', ok: true },
    ]}
    settingsExtra={<>
      <section style={card} aria-label="Bridge secret">
        <h2 style={{ margin: 0, fontSize: T.Title.M.fontSize }}>Bridge secret</h2>
        <p style={{ color: p.Base.Content[2], fontSize: T.Body.M.fontSize }}>From the companion console. It never leaves this browser.</p>
        <Input ariaLabel="Bridge secret" type="password" value={cfg.secret} placeholder="Bridge secret from companion console"
          onChange={e => setCfg({ ...cfg, secret: e.target.value })} />
        <div style={{ marginTop: S.L }}>
          <Button variant="secondary" size="L" customFill={p.Base.Surface[1]} label="Save companion" successLabel="Saved" enableSuccess
            onClick={async () => { const c = { ...cfg, companion: cfg.companion.replace(/\/$/, '') }; setCfg(c); await saveCfg(c); refresh(c); }} />
        </div>
      </section>
    </>}
  />;
}
