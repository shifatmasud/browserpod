// Opt-in Sentry, off unless BROWSERPOD_SENTRY_DSN (or SENTRY_DSN) is set.
// Scrubbed by construction: only error class, allowlisted tool tag, version.
// Never message, stack, URL, page text, typed text, cookies, or tokens.
const TOOLS=new Set(['browser_status','browser_tabs','browser_snapshot','browser_screenshot','browser_console','browser_network','browser_downloads','browser_cookies','browser_navigate','browser_tab_new','browser_tab_close','browser_tab_focus','browser_click','browser_type','browser_key','browser_scroll','browser_wait','browser_evaluate','browser_observe','browser_run','browser_interrupt','browser_screencast','handler','relay']);
const EXPECTED=/^(extension_offline|extension_timeout|paused|scope_required|device_auth|bad_pairing_code|device_already_claimed)/;
export function sentryDsn(env={}){const d=env.BROWSERPOD_SENTRY_DSN||env.SENTRY_DSN||'';
  try{const u=new URL(d);return u.protocol==='https:'&&u.username?d:''}catch{return ''}}
export function createSentry({dsn='',version='0.2.1',fetchImpl=globalThis.fetch}={}){
  const valid=sentryDsn({SENTRY_DSN:dsn});
  return {configured:!!valid,
    async capture(error,{tool='handler'}={}){
      if(!valid||!fetchImpl)return false;
      const msg=String(error?.message||error||'');
      if(EXPECTED.test(msg))return false;
      const u=new URL(valid);const project=u.pathname.replace(/\//g,'');
      const event={event_id:[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join(''),
        timestamp:new Date().toISOString(),platform:'javascript',level:'error',release:`browserpod@${version}`,
        exception:{values:[{type:/^[A-Za-z]+Error$/.test(error?.name||'')?error.name:'Error',value:'browserpod internal error'}]},
        tags:{tool:TOOLS.has(tool)?tool:'handler',pod:'browserpod'}};
      try{const r=await fetchImpl(`${u.protocol}//${u.host}/api/${project}/envelope/`,{method:'POST',
        headers:{'Content-Type':'application/x-sentry-envelope','X-Sentry-Auth':`Sentry sentry_version=7, sentry_key=${u.username}`},
        body:`${JSON.stringify({event_id:event.event_id,sent_at:event.timestamp})}\n${JSON.stringify({type:'event'})}\n${JSON.stringify(event)}`});
        return r.ok}catch{return false}}}};
