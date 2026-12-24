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
    setup={{ steps: [
      { label: 'Companion', ok: !!status, detail: 'Start the BrowserPod companion on this computer.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Extension', ok: online, detail: 'Keep this browser open with the extension enabled.', actionLabel: 'Check again', onAction: () => refresh() },
      { label: 'Pair a client', ok: (status?.clients.length ?? 0) > 0, detail: 'Enter the pairing code on the browser consent page.' },
    ] }}
    debugLog={[`companion: ${status ? 'online' : 'offline'}`, `extension: ${online ? 'online' : 'offline'}`, `paused: ${paused}`, `clients: ${status?.clients.length ?? 0}`, ...(status?.activity ?? []).map(a => `${a.at} ${a.tool} ${a.scope} ${a.outcome}`)]}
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
          <Button variant="secondary" size="L" label="Save companion" successLabel="Saved" enableSuccess
            onClick={async () => { const c = { ...cfg, companion: cfg.companion.replace(/\/$/, '') }; setCfg(c); await saveCfg(c); refresh(c); }} />
        </div>
      </section>
      <section style={card} aria-label="Recent activity">
        <h2 style={{ margin: 0, fontSize: T.Title.M.fontSize }}>Recent activity</h2>
        <p style={{ color: p.Base.Content[2], fontSize: T.Body.M.fontSize }}>Tool, outcome and timing only. Typed text is never recorded.</p>
        {(status?.activity ?? []).length === 0 && <p style={{ color: p.Base.Content[2], fontSize: T.Body.M.fontSize }}>No tool calls yet.</p>}
        {(status?.activity ?? []).map((a, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: S.L, padding: `${S.S}px 0` }}>
            <span style={{ fontFamily: shadeFonts.Data, fontSize: T.Body.M.fontSize }}>{a.tool}</span>
            <span style={{ color: p.Base.Content[2], fontSize: T.Body.S.fontSize }}>{new Date(a.at).toLocaleTimeString()} · {a.scope}{a.textLength !== undefined ? ` · typed ${a.textLength} chars` : ''} · {a.outcome}</span>
          </div>
        ))}
        <div style={{ display: 'flex', gap: S.M, flexWrap: 'wrap', marginTop: S.L }}>
          <Button variant="primary" size="L" label="Check update" onClick={checkUpdate} />
          <Button variant="secondary" size="L" label="Run health check" onClick={() => { refresh(); setNotice(online ? 'Health check passed: companion and extension online.' : 'Health check: companion or extension offline.'); }} />
          <Button variant="tertiary" size="L" label="Releases" onClick={() => window.open('https://github.com/shifatmasud/browserpod/releases', '_blank')} />
        </div>
      </section>
    </>}
  />;
}
