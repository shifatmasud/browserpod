// BrowserPod extension service worker. Transport: ONE persistent outbound
// WebSocket per configured path — direct to the owner's companion
// (loopback/LAN/tailnet, preferred) and/or relay to the owner's own
// Cloudflare Worker (fallback) — keepalive ping/pong with RTT only
// while a lease/command/screencast is live; idle worker sleeps.
// Executes tools via
// tabs/scripting + debugger (CDP).
// Chrome uses chrome.debugger (trusted input, console+network capture).
// Firefox has no debugger API: DOM events for input, tabs.captureTab for
// screenshots, webRequest for the network log, MAIN-world content scripts for
// console capture. Untrusted input events: isTrusted checks and browser-level
// shortcuts (real ctrl+a, F5) do not fire there.
// PodLink protocol core (video/state/control/presence planes). Chrome SW
// loads it here; Firefox lists podlink.js before background.js in
// manifest.firefox.json background.scripts.
if(typeof importScripts==='function'&&!globalThis.PodLink)importScripts('podlink.js');
const PL=globalThis.PodLink;
const B=globalThis.browser||chrome;
const hasCdp=typeof B.debugger?.attach==='function';
const consoleLog=new Map(), networkLog=new Map(), networkRequests=new Map(); const attached=new Set(), axEnabled=new Set();
async function cfg(){return B.storage.local.get({mode:'relay',relay:'',room:'',deviceSecret:'',companion:'http://127.0.0.1:8765',secret:'',paused:false,guard:true,control:true,keepAwake:true,autoUpdate:true,autoPermission:false,autoPermissionAskAt:0,webhookUrl:'',webhookSecret:'',webhookApps:''});}
// console/network capture only while configured and not paused - same outcome
// as Chrome's capture-while-attached model, but explicit and uniform, so pause
// means pause in both browsers. Fails closed until the first storage read.
let captureEnabled=false;
// Owner pause, mirrored in memory via storage.onChanged so the script
// runner's per-step gate never pays a storage read per step.
let pausedFlag=false;
async function refreshCapture(){const c=await cfg();pausedFlag=!!c.paused;captureEnabled=!c.paused&&!!((c.relay&&c.room)||c.secret);}
refreshCapture();
B.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&(ch.relay||ch.room||ch.secret||ch.companion||ch.mode||ch.paused))refreshCapture();});
async function activeTab(id){ if(id) return B.tabs.get(id);
  const [t]=await B.tabs.query({active:true,lastFocusedWindow:true}); if(!t) throw new Error('no active tab'); return t; }
const push=(m,id,v)=>{const a=m.get(id)||[];a.push(v);m.set(id,a.slice(-100));};
async function cdp(tabId,method,params={}){
  if(!attached.has(tabId)){ await B.debugger.attach({tabId},'1.3'); attached.add(tabId);
    await B.debugger.sendCommand({tabId},'Page.enable');
    await B.debugger.sendCommand({tabId},'Runtime.enable');
    await B.debugger.sendCommand({tabId},'Network.enable');
    await B.debugger.sendCommand({tabId},'Log.enable'); }
  return B.debugger.sendCommand({tabId},method,params);
}
// PodLink session state: one lease (single driver) + cursor, per-tab state
// planes (DOM/AX diff seq) and screencast sessions (ack + drop-old).
const podLease=new PL.Lease({ttlMs:30000});
const statePlanes=new Map(), screencasts=new Map();
function screencastFor(tabId){
  let s=screencasts.get(tabId);
  if(!s){s=new PL.ScreencastSession({capacity:2,
    ack:sessionId=>B.debugger.sendCommand({tabId},'Page.screencastFrameAck',{sessionId})});
    screencasts.set(tabId,s);}
  return s;
}
async function stopScreencast(tabId){
  const s=screencasts.get(tabId); if(s)s.stop();
  if(hasCdp&&attached.has(tabId))try{await cdp(tabId,'Page.stopScreencast');}catch{}
  return s?s.summary():{running:false};
}
// Owner pause is a kill switch for realtime too: revoke lease, stop capture.
B.storage.onChanged.addListener(async(ch,area)=>{
  if(area==='local'&&ch.paused)pausedFlag=!!ch.paused.newValue;
  if(area==='local'&&ch.paused?.newValue){podLease.revoke('owner_pause');
    for(const id of [...screencasts.keys()])await stopScreencast(id);}
});
if(hasCdp){
  B.debugger.onDetach.addListener(src=>{attached.delete(src.tabId);axEnabled.delete(src.tabId);screencasts.get(src.tabId)?.stop();});
  B.debugger.onEvent.addListener(async(src,method,p)=>{
    // Screencast ack first, before any await that could stall the stream:
    // CDP sends no next frame until this one is acked.
    if(method==='Page.screencastFrame'){await screencastFor(src.tabId).onFrame(p);return;}
    await refreshCapture();
    if(!captureEnabled)return;
    if(method==='Runtime.consoleAPICalled')push(consoleLog,src.tabId,{type:p.type,text:(p.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,500),at:Date.now()});
    if(method==='Log.entryAdded')push(consoleLog,src.tabId,{type:p.entry.level,text:String(p.entry.text).slice(0,500),at:Date.now()});
    if(method==='Network.requestWillBeSent'){
      let reqs=networkRequests.get(src.tabId);if(!reqs){reqs=new Map();networkRequests.set(src.tabId,reqs)}
      if(p.redirectResponse){const prev=reqs.get(p.requestId);if(prev){prev.url=p.redirectResponse.url;prev.status=p.redirectResponse.status;prev.at=Date.now()}}
      const entry={method:p.request.method,url:p.request.url,status:null,at:Date.now()};
      push(networkLog,src.tabId,entry);reqs.set(p.requestId,entry);
      if(reqs.size>200)reqs.delete(reqs.keys().next().value);
    }
    if(method==='Network.responseReceived'){
      const reqs=networkRequests.get(src.tabId),entry=reqs?.get(p.requestId);
      if(entry){entry.url=p.response.url;entry.status=p.response.status;entry.at=Date.now();reqs.delete(p.requestId)}
      else push(networkLog,src.tabId,{method:'',url:p.response.url,status:p.response.status,at:Date.now()});
    }
    if(method==='Network.loadingFailed'){
      const reqs=networkRequests.get(src.tabId),entry=reqs?.get(p.requestId);
      if(entry){entry.status=-1;entry.error=String(p.errorText||'failed').slice(0,120);entry.at=Date.now();reqs.delete(p.requestId)}
    }
  });
}else{
  // Firefox: console arrives via console-hook.js (MAIN world) -> console-relay.js
  B.runtime.onMessage.addListener(async(m,sender)=>{await refreshCapture();
    if(m?.__bpConsole&&sender.tab&&captureEnabled)push(consoleLog,sender.tab.id,{type:m.type,text:m.text,at:m.at});});
  if(B.webRequest){
    const filter={urls:['<all_urls>']};
    const reqsFor=tabId=>{let reqs=networkRequests.get(tabId);if(!reqs){reqs=new Map();networkRequests.set(tabId,reqs)}return reqs;};
    B.webRequest.onBeforeRequest.addListener(async d=>{await refreshCapture(); if(d.tabId<0||!captureEnabled)return;
      const entry={method:d.method,url:d.url,status:null,at:Date.now()};
      push(networkLog,d.tabId,entry);
      const reqs=reqsFor(d.tabId);reqs.set(d.requestId,entry);
      if(reqs.size>200)reqs.delete(reqs.keys().next().value);},filter);
    B.webRequest.onBeforeRedirect.addListener(async d=>{await refreshCapture(); if(d.tabId<0||!captureEnabled)return;
      const entry=reqsFor(d.tabId).get(d.requestId); // stays tracked; the follow-up request reuses the id
      if(entry){entry.status=d.statusCode;entry.at=Date.now()}},filter);
    B.webRequest.onCompleted.addListener(async d=>{await refreshCapture(); if(d.tabId<0||!captureEnabled)return;
      const reqs=reqsFor(d.tabId),entry=reqs.get(d.requestId);
      if(entry){entry.status=d.statusCode;entry.at=Date.now();reqs.delete(d.requestId)}
      else push(networkLog,d.tabId,{method:d.method,url:d.url,status:d.statusCode,at:Date.now()});},filter);
    B.webRequest.onErrorOccurred.addListener(async d=>{await refreshCapture(); if(d.tabId<0||!captureEnabled)return;
      const reqs=reqsFor(d.tabId),entry=reqs.get(d.requestId);
      if(entry){entry.status=-1;entry.error=String(d.error||'failed').slice(0,120);entry.at=Date.now();reqs.delete(d.requestId)}},filter);
  }
}
B.tabs.onRemoved.addListener(id=>{consoleLog.delete(id);networkLog.delete(id);networkRequests.delete(id);attached.delete(id);axEnabled.delete(id);statePlanes.delete(id);screencasts.delete(id);});
const snapshotFn=()=>{ // runs in page; refs stable within page load
  const els=[...document.querySelectorAll('a,button,input,textarea,select,[role=button],[role=link],[contenteditable]')]
    .filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;}).slice(0,300);
  return {url:location.href,title:document.title,text:document.body.innerText.slice(0,4000),
    elements:els.map((e,i)=>{e.dataset.browserpodRef='e'+i;const r=e.getBoundingClientRect();
      return {ref:'e'+i,tag:e.tagName.toLowerCase(),role:e.getAttribute('role')||'',type:e.type||'',
        name:(e.getAttribute('aria-label')||e.innerText||(e.type==='password'?'':e.value)||e.placeholder||'').trim().slice(0,120),
        disabled:!!e.disabled,focused:document.activeElement===e,checked:!!e.checked,
        x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})};
};
async function execIn(tabId,func,args=[],world){
  const [r]=await B.scripting.executeScript({target:{tabId},func,args,...(world?{world}:{} )}); return r.result; }
async function refCenter(tabId,ref){ const p=await execIn(tabId,r=>{const e=document.querySelector('[data-browserpod-ref="'+CSS.escape(r)+'"]');
  if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();
  return {x:b.x+b.width/2,y:b.y+b.height/2};},[ref]); if(!p)throw new Error('ref_not_found: take browser_snapshot again'); return p; }
// Agent presence: browser-viewport border glow + gliding agent cursor +
// "Agent controlling" pill, matching DroidPod/WinPod. The overlay is
// pointer-events:none, refreshes a 10s lease on every agent action, and is
// removed before screenshots so captures stay clean.
async function showAgentOverlay(tabId,p){try{await execIn(tabId,pt=>{
  let root=document.getElementById('browserpod-agent-overlay');
  if(!root){
    root=document.createElement('div');root.id='browserpod-agent-overlay';
    root.style.cssText='position:fixed;inset:0;z-index:2147483646;pointer-events:none;box-shadow:inset 0 0 0 2px rgba(217,167,247,.95),inset 0 0 18px 4px rgba(106,27,154,.55),inset 0 0 64px 12px rgba(106,27,154,.28);border-radius:2px';
    const label=document.createElement('div');label.id='browserpod-agent-label';label.textContent='Agent controlling';
    label.style.cssText='position:fixed;left:50%;bottom:18px;transform:translateX(-50%);padding:6px 14px;border-radius:999px;background:rgba(30,30,30,.92);color:#e0e0e0;font:500 12.5px system-ui,sans-serif;letter-spacing:.01em;box-shadow:0 0 0 1px rgba(217,167,247,.45),0 4px 18px rgba(0,0,0,.35)';
    const dot=document.createElement('span');dot.style.cssText='display:inline-block;width:7px;height:7px;border-radius:50%;background:#d9a7f7;margin-right:8px;vertical-align:1px';
    label.prepend(dot);root.appendChild(label);
    const cur=document.createElement('div');cur.id='browserpod-pointer';
    cur.style.cssText='position:fixed;left:50%;top:50%;width:28px;height:28px;pointer-events:none;transform:translate(-6px,-3px);transition:left 300ms cubic-bezier(.22,1,.36,1),top 300ms cubic-bezier(.22,1,.36,1);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);clip-path:path(\'M6 3 L22 14 L15 16 L18 23 L14.5 25 L11.5 18 L6 22 Z\');background:linear-gradient(135deg,rgba(255,255,255,.95),rgba(234,243,255,.72),rgba(217,167,247,.65));filter:drop-shadow(0 0 6px rgba(106,27,154,.65))';
    root.appendChild(cur);document.documentElement.appendChild(root);
  }
  if(pt){const cur=document.getElementById('browserpod-pointer');
    if(cur){cur.style.left=pt.x+'px';cur.style.top=pt.y+'px';}}
  clearTimeout(window.__browserpodOverlayTimer);
  window.__browserpodOverlayTimer=setTimeout(()=>root.remove(),10000);
},[p||null]);}catch{}}
async function showPointer(tabId,p){return showAgentOverlay(tabId,p);}
async function hideAgentOverlay(tabId){try{await execIn(tabId,()=>{clearTimeout(window.__browserpodOverlayTimer);document.getElementById('browserpod-agent-overlay')?.remove();});}catch{}}

async function mouse(tabId,type,x,y,button='left',clickCount=1){
  await cdp(tabId,'Input.dispatchMouseEvent',{type,x,y,button,clickCount}); }
// DOM fallback input path (no CDP): untrusted events, isTrusted checks fail.
async function domClick(tabId,p){await execIn(tabId,pt=>{
  const e=document.elementFromPoint(pt.x,pt.y)||document.body;
  if(e.focus)e.focus(); // untrusted events do not move focus; emulate mousedown focus
  for(const t of['pointerover','mouseover','pointerdown','mousedown','pointerup','mouseup','click']){
    const Ev=t.startsWith('pointer')?PointerEvent:MouseEvent;
    e.dispatchEvent(new Ev(t,{bubbles:true,cancelable:true,clientX:pt.x,clientY:pt.y,button:0}));}},[p]);}
async function domType(tabId,text,ref){const ok=await execIn(tabId,(txt,rf)=>{
  // Target the ref element itself: pages can steal focus (untrusted clicks do
  // not really move it), so activeElement is unreliable as the typing target.
  const e=(rf&&document.querySelector('[data-browserpod-ref="'+CSS.escape(rf)+'"]'))||document.activeElement;
  if(!e||e===document.body)return'no_focus';
  const isArea=e.tagName==='TEXTAREA';
  const isInput=e.tagName==='INPUT'&&!/^(button|submit|checkbox|radio|file|image|range|color|hidden|reset)$/i.test(e.type||'text');
  if(!isArea&&!isInput&&!e.isContentEditable)return'not_editable:'+e.tagName.toLowerCase();
  if(e.focus)e.focus();
  if(document.activeElement===e&&document.execCommand&&document.execCommand('insertText',false,txt))return'ok';
  if(e.isContentEditable)return'focus_failed'; // contenteditable has no value setter; insertText is the only path
  const proto=isArea?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  const set=proto&&Object.getOwnPropertyDescriptor(proto,'value')?.set;
  if(!set)return'not_editable';
  set.call(e,(e.value||'')+txt);
  e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:txt}));
  e.dispatchEvent(new Event('change',{bubbles:true})); return'ok';},[text,ref||null]);
  if(ok!=='ok')throw new Error('type_failed: '+ok);}
async function domKey(tabId,k,ref){await execIn(tabId,(kd,rf)=>{
  const e=(rf&&document.querySelector('[data-browserpod-ref="'+CSS.escape(rf)+'"]'))||document.activeElement||document.body;
  if(e.focus)e.focus(); // key handlers on real sites are often focus-dependent
  const init={key:kd.key,code:kd.code,bubbles:true,cancelable:true,
    ctrlKey:!!(kd.modifiers&2),altKey:!!(kd.modifiers&1),metaKey:!!(kd.modifiers&4),shiftKey:!!(kd.modifiers&8)};
  const mk=type=>{const ev=new KeyboardEvent(type,init);
    // Legacy handlers read keyCode/which, which the constructor cannot set -
    // shadow the prototype getters with own properties instead.
    Object.defineProperty(ev,'keyCode',{value:kd.keyCode||0});
    Object.defineProperty(ev,'which',{value:kd.keyCode||0});
    return ev;};
  e.dispatchEvent(mk('keydown'));
  if((kd.key&&kd.key.length===1)||kd.key==='Enter')e.dispatchEvent(mk('keypress'));
  e.dispatchEvent(mk('keyup'));
  // Enter submits a form only from a single-line control, never textarea/contenteditable.
  if(kd.key==='Enter'&&e.form&&e.tagName!=='TEXTAREA'&&!e.isContentEditable)e.form.requestSubmit();},[k,ref||null],'MAIN');}
async function waitForTabLoad(tabId,url){
  await new Promise(r=>{let done=false;const fin=()=>{if(!done){done=true;B.tabs.onUpdated.removeListener(f);r();}};
    const f=(id,info)=>{if(id===tabId&&info.status==='complete')fin();};
    B.tabs.onUpdated.addListener(f);setTimeout(fin,15000);
    B.tabs.get(tabId).then(t=>{if(t.status==='complete'&&t.url===url)fin();}).catch(fin);});
  return B.tabs.get(tabId);
}

// Event-driven condition wait: MutationObserver + navigation events in
// the page (CDP Runtime.evaluate awaitPromise on Chrome, promise-returning
// scripting on Firefox), raced with tabs.onUpdated for full navigations
// that destroy the page context. Resolves the moment the condition lands
// — no settle sleep, no snapshot polling.
const waitConditionFn=(cond,timeoutMs)=>new Promise(resolve=>{
  const nameOf=e=>(e.getAttribute('aria-label')||e.innerText||(e.type==='password'?'':e.value)||e.placeholder||'').trim();
  const check=()=>{try{
    if(cond.text!==undefined&&!(document.body?.innerText||'').includes(cond.text))return false;
    if(cond.urlIncludes!==undefined&&!location.href.includes(cond.urlIncludes))return false;
    if(cond.target!==undefined){const t=cond.target;
      if(Number.isFinite(t.x)&&Number.isFinite(t.y)&&!t.ref&&!t.name)return true;
      const els=[...document.querySelectorAll('a,button,input,textarea,select,[role=button],[role=link],[contenteditable]')]
        .filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;});
      const matches=t.ref?els.filter(e=>e.dataset.browserpodRef===t.ref)
        :els.filter(e=>(t.name===undefined||nameOf(e).toLowerCase().includes(String(t.name).toLowerCase()))&&
          (t.role===undefined||(e.getAttribute('role')||'')===t.role)&&
          (t.tag===undefined||e.tagName.toLowerCase()===t.tag)&&
          (t.type===undefined||(e.type||'')===t.type));
      if(matches.length!==1)return false;}
    return true;}catch{return false;}};
  if(check())return resolve(true);
  if(timeoutMs<=0)return resolve(false);
  let done=false;
  const fin=v=>{if(done)return;done=true;obs.disconnect();
    removeEventListener('popstate',onNav);removeEventListener('hashchange',onNav);
    clearTimeout(timer);resolve(v);};
  const onNav=()=>{if(check())fin(true);};
  const obs=new MutationObserver(()=>{if(check())fin(true);});
  obs.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
  addEventListener('popstate',onNav);addEventListener('hashchange',onNav);
  const timer=setTimeout(()=>fin(check()),timeoutMs);
});
function waitTabEvent(tabId,ms){
  return new Promise(r=>{let done=false;
    const fin=()=>{if(!done){done=true;B.tabs.onUpdated.removeListener(f);clearTimeout(t);r();}};
    const f=id=>{if(id===tabId)fin();};
    const t=setTimeout(fin,Math.max(0,ms));
    B.tabs.onUpdated.addListener(f);});
}
async function waitForCondition(tabId,step,timeoutMs){
  const cond={};
  if(step.text!==undefined)cond.text=step.text;
  if(step.urlIncludes!==undefined)cond.urlIncludes=step.urlIncludes;
  if(step.target!==undefined)cond.target=step.target;
  const deadline=Date.now()+Math.max(0,timeoutMs);
  for(;;){
    const remaining=deadline-Date.now();
    try{
      let found;
      if(hasCdp){
        const r=await cdp(tabId,'Runtime.evaluate',{
          expression:`(${waitConditionFn.toString()})(${JSON.stringify(cond)},${Math.max(0,remaining)})`,
          awaitPromise:true,returnByValue:true});
        if(r.exceptionDetails)throw new Error('wait_context_gone');
        found=r.result?.value;
      }else{
        found=await execIn(tabId,waitConditionFn,[cond,Math.max(0,remaining)]);
      }
      if(typeof found==='boolean')return found;
      return !!found;
    }catch(e){
      // Full navigation destroyed the page context mid-wait: wait for the
      // tab event (never a sleep-poll), then re-arm the observer.
      if(Date.now()>=deadline)return false;
      await waitTabEvent(tabId,deadline-Date.now());
      if(Date.now()>=deadline)return false;
    }
  }
}
// PodLink state collection: DOM semantic tree + (Chrome) AX tree, one
// node list for diffing. AX failure degrades to DOM-only, named in result.
async function collectState(tabId){
  const capturedAt=Date.now(); // stamp at collect start: honest oldest age
  // DOM snapshot and AX tree are independent reads: pipeline them instead
  // of paying both round-trips serially on every observe/run. AX is
  // enabled once per tab, not once per collect.
  const axP=(async()=>{
    if(!hasCdp)return{ax:[],axError:null};
    try{
      if(!axEnabled.has(tabId)){await cdp(tabId,'Accessibility.enable');axEnabled.add(tabId);}
      const r=await cdp(tabId,'Accessibility.getFullAXTree',{depth:12});
      return{ax:(r.nodes||[]).filter(n=>!n.ignored&&n.role?.value&&n.role.value!=='none')
        .slice(0,300).map(n=>({key:'ax:'+n.nodeId,source:'ax',ref:null,tag:'',
          role:n.role.value,type:'',name:String(n.name?.value||'').slice(0,120)})),axError:null};
    }catch(e){axEnabled.delete(tabId);return{ax:[],axError:String(e.message||e).slice(0,120)};}
  })();
  const [dom,{ax,axError}]=await Promise.all([execIn(tabId,snapshotFn),axP]);
  return {...dom,capturedAt,elements:[...(dom.elements||[]),...ax],axNodes:ax.length,axError};
}
function planeFor(tabId){
  let p=statePlanes.get(tabId);
  if(!p){p=new PL.StatePlane({maxDiffNodes:120});statePlanes.set(tabId,p);}
  return p;
}
const tools={
  async browser_tabs(){return (await B.tabs.query({})).map(t=>({tabId:t.id,url:t.url,title:t.title,active:t.active}));},
  async browser_tab_new(a){const t=await B.tabs.create({url:a.url||'about:blank'});
    if(!a.url)return{tabId:t.id,url:t.url};
    const nt=await waitForTabLoad(t.id,a.url);return{tabId:nt.id,url:nt.url,title:nt.title};},
  async browser_tab_close(a){await B.tabs.remove(a.tabId);return{closed:a.tabId};},
  async browser_tab_focus(a){const t=await B.tabs.update(a.tabId,{active:true});
    await B.windows.update(t.windowId,{focused:true});return{tabId:t.id,url:t.url};},
  async browser_navigate(a){ if(a.newTab)return tools.browser_tab_new(a);
    const t=await activeTab(a.tabId); await B.tabs.update(t.id,{url:a.url});
    const nt=await waitForTabLoad(t.id,a.url); return{tabId:nt.id,url:nt.url,title:nt.title};},
  async browser_snapshot(a){const t=await activeTab(a.tabId);const capturedAt=Date.now();
    return{tabId:t.id,capturedAt,...await execIn(t.id,snapshotFn)};},
  async browser_screenshot(a){const t=await activeTab(a.tabId);await hideAgentOverlay(t.id);
    if(hasCdp){const r=await cdp(t.id,'Page.captureScreenshot',{format:'png'});return{tabId:t.id,url:t.url,__image:r.data};}
    const du=await (B.tabs.captureTab?B.tabs.captureTab(t.id,{format:'png'})
      :B.tabs.captureVisibleTab(t.windowId,{format:'png'})); // Chromium fallback: active tab of that window
    return{tabId:t.id,url:t.url,__image:du.split(',')[1]};},
  async browser_console(a){const t=await activeTab(a.tabId);
    if(hasCdp)await cdp(t.id,'Runtime.enable');
    return{tabId:t.id,messages:consoleLog.get(t.id)||[]};},
  async browser_network(a){const t=await activeTab(a.tabId);
    if(hasCdp)await cdp(t.id,'Network.enable');
    return{tabId:t.id,requests:(networkLog.get(t.id)||[]).slice(-50)};},
  async browser_downloads(){return (await B.downloads.search({limit:20,orderBy:['-startTime']}))
    .map(d=>({id:d.id,filename:d.filename,url:d.url,state:d.state}));},
  async browser_cookies(a){const list=await B.cookies.getAll({url:a.url});
    return list.map(c=>({name:c.name,value:c.value,domain:c.domain,path:c.path,httpOnly:c.httpOnly,secure:c.secure}));},
  async browser_click(a){const t=await activeTab(a.tabId);
    const p=a.ref?await refCenter(t.id,a.ref):{x:a.x,y:a.y}; showPointer(t.id,p); // presence never blocks input
    if(hasCdp){await Promise.all([mouse(t.id,'mouseMoved',p.x,p.y),
      mouse(t.id,'mousePressed',p.x,p.y),mouse(t.id,'mouseReleased',p.x,p.y)]);}
    else await domClick(t.id,p);
    return{clicked:p,tabId:t.id,via:a.ref?'semantic':'coordinate'};},
  async browser_type(a){const t=await activeTab(a.tabId);
    if(a.ref){const p=await refCenter(t.id,a.ref);
      if(hasCdp){await Promise.all([mouse(t.id,'mousePressed',p.x,p.y),mouse(t.id,'mouseReleased',p.x,p.y)]);}
      else{await domClick(t.id,p);
        // elementFromPoint may hit a child/overlay; the ref element itself is the typing target.
        await execIn(t.id,r=>document.querySelector('[data-browserpod-ref="'+CSS.escape(r)+'"]')?.focus?.(),[a.ref]);}}
    if(hasCdp)await cdp(t.id,'Input.insertText',{text:a.text||''});
    else await domType(t.id,a.text||'',a.ref);
    if(a.submit)await tools.browser_key({tabId:t.id,key:'Enter',ref:a.ref});
    return{typedLength:(a.text||'').length,tabId:t.id};}, // never echo text
  async browser_key(a){const t=await activeTab(a.tabId);
    const mods={ctrl:2,control:2,alt:1,shift:8,meta:4,cmd:4};
    const parts=String(a.key||'').split('+');let key=parts.pop();
    if(!key)throw new Error('key_required');
    const modifiers=parts.reduce((m,p)=>m|(mods[p.toLowerCase()]||0),0);
    const named={enter:'Enter',escape:'Escape',esc:'Escape',tab:'Tab',backspace:'Backspace',delete:'Delete',
      arrowup:'ArrowUp',arrowdown:'ArrowDown',arrowleft:'ArrowLeft',arrowright:'ArrowRight',
      home:'Home',end:'End',pageup:'PageUp',pagedown:'PageDown',space:' '};
    key=named[key.toLowerCase()]||key;
    const codes={Enter:'Enter',Escape:'Escape',Tab:'Tab',Backspace:'Backspace',Delete:'Delete',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Home:'Home',End:'End',PageUp:'PageUp',PageDown:'PageDown',' ':'Space',
      '0':'Digit0','1':'Digit1','2':'Digit2','3':'Digit3','4':'Digit4','5':'Digit5','6':'Digit6','7':'Digit7','8':'Digit8','9':'Digit9',
      '-':'Minus','=':'Equal','[':'BracketLeft',']':'BracketRight','\\':'Backslash',';':'Semicolon',"'":'Quote','`':'Backquote',',':'Comma','.':'Period','/':'Slash'};
    const code=codes[key]||(/^[a-z]$/i.test(key)?'Key'+key.toUpperCase():key);
    const keyCodes={Enter:13,Escape:27,Tab:9,Backspace:8,Delete:46,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,PageUp:33,PageDown:34,' ':32};
    const windowsVirtualKeyCode=keyCodes[key]||(/^[a-z0-9]$/i.test(key)?key.toUpperCase().charCodeAt(0):0);
    const commandKey=modifiers&(1|2|4);
    const text=commandKey?'':(key.length===1?key:(key==='Enter'?'\r':''));
    if(hasCdp){
      await Promise.all([
        cdp(t.id,'Input.dispatchKeyEvent',{type:text?'keyDown':'rawKeyDown',key,code,modifiers,windowsVirtualKeyCode,text,unmodifiedText:text}),
        cdp(t.id,'Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers,windowsVirtualKeyCode})]);
    }else await domKey(t.id,{key,code,modifiers,keyCode:windowsVirtualKeyCode},a.ref);
    return{key:a.key,tabId:t.id};},
  async browser_scroll(a){const t=await activeTab(a.tabId);showPointer(t.id,{x:a.x||400,y:a.y||400});
    if(a.ref){await refCenter(t.id,a.ref);return{scrolledTo:a.ref};}
    if(hasCdp)await cdp(t.id,'Input.dispatchMouseEvent',{type:'mouseWheel',x:a.x||400,y:a.y||400,deltaX:0,deltaY:a.dy||600});
    else await execIn(t.id,d=>window.scrollBy({top:d,behavior:'instant'}),[a.dy||600]);
    return{dy:a.dy||600,tabId:t.id};},
  async browser_wait(a){const t=await activeTab(a.tabId);
    if(a.text){const found=await waitForCondition(t.id,{text:a.text},a.ms||5000);
      return{found:found?a.text:false};}
    await new Promise(r=>setTimeout(r,a.ms||1000)); // explicit timed wait only
    return{waited:a.ms||1000};},
  async browser_evaluate(a){const t=await activeTab(a.tabId);
    if(hasCdp){
      const r=await cdp(t.id,'Runtime.evaluate',{expression:a.script,awaitPromise:true,returnByValue:true});
      if(r.exceptionDetails)throw new Error('evaluate_error: '+(r.exceptionDetails.text||'exception'));
      return{result:r.result?.value??r.result?.description??null};}
    // Firefox: MAIN-world scripting eval. Blocked by pages with a CSP that
    // disallows unsafe-eval; promise results are not awaited.
    try{const r=await B.scripting.executeScript({target:{tabId:t.id},world:'MAIN',
        func:s=>window.eval(s),args:[a.script||'']});
      return{result:r[0]?.result??null};}
    catch(e){throw new Error('evaluate_error: '+e.message);}},
  // --- PodLink realtime (additive; legacy tools above unchanged) ---------
  // State plane: snapshot once, then seq diffs. Pass sinceSeq from the last
  // observe/run result to get a diff; omit/stale => resync snapshot.
  async browser_observe(a){const t=await activeTab(a.tabId);
    const state=await collectState(t.id);
    const msg=planeFor(t.id).observe(state,a.sinceSeq??null);
    return{tabId:t.id,axNodes:state.axNodes,axError:state.axError,
      lease:podLease.summary(),transport:transportStatus(),...msg};},
  // Control plane: one local script of semantic intents under the lease.
  // Steps: tap/type/key/scroll/navigate/wait/assert/read with target
  // {ref}|{name,role,tag,type}|{x,y fallback}. Divergence stops the script.
  async browser_run(a){const t=await activeTab(a.tabId);
    const owner=String(a.owner||'agent').slice(0,60);
    const got=podLease.acquire(owner);
    if(!got.ok)throw new Error('lease_held_by_other: '+got.owner);
    const snapCache=new PL.SnapshotCache({maxAgeMs:40});
    const input=fn=>async(...args)=>{try{return await fn(...args);}finally{snapCache.invalidate();}};
    const fetchSnap=()=>tools.browser_snapshot({tabId:t.id});
    const adapter={
      snapshot:async()=>snapCache.get(fetchSnap),
      // Reversible speculative prep only (snapshot/target resolution);
      // runScript gates intents, input still fires under lease check.
      prep:async step=>PL.isReversiblePrep(step)?snapCache.prep(fetchSnap):null,
      click:input(async target=>tools.browser_click({tabId:t.id,ref:target.ref||undefined,x:target.x,y:target.y})),
      type:input(async(target,text,submit)=>tools.browser_type({tabId:t.id,ref:target?.ref||undefined,text,submit})),
      key:input(async key=>tools.browser_key({tabId:t.id,key})),
      scroll:input(async(dy,target)=>tools.browser_scroll({tabId:t.id,dy,ref:target?.ref})),
      navigate:input(async url=>tools.browser_navigate({tabId:t.id,url})),
      waitFor:async(step,timeoutMs)=>waitForCondition(t.id,step,timeoutMs),
    };
    try{
      const out=await PL.runScript(a.steps,adapter,{lease:podLease,owner,
        beforeStep:async()=>{
          if(pausedFlag){podLease.revoke('owner_pause');throw new Error('paused_by_owner');}},
        onCursor:p=>{try{podLease.setCursor(owner,p);}catch{} showPointer(t.id,p);}});
      const state=await collectState(t.id).catch(()=>null);
      const observe=state?planeFor(t.id).observe(state,a.sinceSeq??null):null;
      return{tabId:t.id,...out,observe,lease:podLease.summary(),transport:transportStatus()};
    }finally{podLease.release(owner);}},
  // Presence plane kill switch: revoke lease (halts a running script before
  // its next input), stop screencast, hide cursor/overlay.
  async browser_interrupt(a){const t=await activeTab(a.tabId).catch(()=>null);
    const revoked=podLease.revoke(String(a.by||'agent_interrupt').slice(0,60));
    let screencast=null;
    if(t){screencast=await stopScreencast(t.id);await hideAgentOverlay(t.id);}
    return{...revoked,tabId:t?.id??null,screencast,lease:podLease.summary()};},
  // Video plane: CDP screencast, ack-immediate + bounded drop-old queue.
  // action start|stop|frame|status. frame returns latest JPEG only —
  // stale frames are dropped, never queued behind RPC.
  async browser_screencast(a){const t=await activeTab(a.tabId);
    const action=a.action||'status';
    if(action==='start'){
      if(!hasCdp)throw new Error('screencast_requires_cdp: Firefox has no debugger API; use browser_screenshot');
      const s=screencastFor(t.id);s.start();
      try{await cdp(t.id,'Page.startScreencast',{format:'jpeg',
        quality:Math.min(90,Math.max(10,a.quality??60)),
        maxWidth:Math.min(1920,Math.max(320,a.maxWidth??1280)),
        maxHeight:Math.min(1920,Math.max(320,a.maxHeight??800)),
        everyNthFrame:Math.max(1,a.everyNthFrame??1)});}
      catch(e){s.stop();throw e;}
      return{tabId:t.id,...s.summary()};}
    if(action==='stop')return{tabId:t.id,...await stopScreencast(t.id)};
    const s=screencasts.get(t.id);
    if(action==='frame'){
      const f=s?.latest();
      if(!f)return{tabId:t.id,frame:null,...(s?s.summary():{running:false,seq:0,dropped:0})};
      return{tabId:t.id,frameSeq:f.seq,metadata:f.metadata,
        dropped:s.summary().dropped,__image:f.data,__mime:'image/jpeg'};}
    if(action==='status')return{tabId:t.id,...(s?s.summary():{running:false,seq:0,queued:0,frames:0,dropped:0,ackErrors:0})};
    throw new Error('unknown screencast action '+action);},
};
// --- transport: direct persistent first, relay fallback -----------------
// Identity: room + deviceSecret generated once here, stored in extension
// storage; only the secret hash is registered with the owner's relay.
const hex=n=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,'0')).join('');
async function ensureIdentity(c){
  if(c.room&&c.deviceSecret)return c;
  c={...c,room:c.room||hex(8),deviceSecret:c.deviceSecret||hex(32)};
  await B.storage.local.set({room:c.room,deviceSecret:c.deviceSecret});
  return c;
}

// Owner toggles, backend-real: guard / indicator / keep-awake / webhook.
const SENSITIVE=/(bank|wallet|password|passwd|login|signin|sign-in|otp|2fa|vault|checkout|payment)/i;
async function runTool(cmd){
  const c=await cfg(); if(c.paused)throw new Error('paused_by_owner');
  if(!tools[cmd.tool])throw new Error('unknown tool '+cmd.tool);
  if(c.guard && cmd.tool!=='browser_tabs' && cmd.tool!=='browser_status'){
    const t=await activeTab(cmd.args?.tabId).catch(()=>null);
    if(t && SENSITIVE.test((t.url||'')+' '+(t.title||''))) throw new Error('sensitive_page_protected');
  }
  if(c.control) try{B.action?.setBadgeText({text:'●'})?.catch?.(()=>{});}catch{}

  if(c.control && !['browser_screenshot','browser_status','browser_tabs','browser_observe','browser_interrupt','browser_screencast'].includes(cmd.tool)){const t=await activeTab(cmd.args?.tabId).catch(()=>null);if(t)showAgentOverlay(t.id,null);}
  if(c.keepAwake) try{B.power?.requestKeepAwake('display');}catch{}
  let outcome='ok';
  try{ return await tools[cmd.tool](cmd.args||{}); }
  catch(e){ outcome='error'; throw e; }
  finally{
    if(c.control) try{B.action?.setBadgeText({text:''})?.catch?.(()=>{});}catch{}
    if(c.keepAwake) try{B.power?.releaseKeepAwake();}catch{}
    if(c.webhookUrl && (!c.webhookApps || c.webhookApps.split(',').map(x=>x.trim()).includes(cmd.tool))){
      fetch(c.webhookUrl,{method:'POST',headers:{'Content-Type':'application/json',...(c.webhookSecret?{'x-browserpod-secret':c.webhookSecret}:{})},
        body:JSON.stringify({tool:cmd.tool,outcome,at:new Date().toISOString()})}).catch(()=>{});
    }
  }
}
async function checkUpdate(){
  const c=await cfg(); if(!c.autoUpdate)return;
  try{const r=await fetch('https://api.github.com/repos/shifatmasud/browserpod/releases/latest');
    const j=await r.json(); const latest=String(j.tag_name||'').replace(/^v/,'');
    const cur=B.runtime.getManifest().version;
    await B.storage.local.set({updateAvailable:latest&&latest!==cur?latest:''});
    if(latest&&latest!==cur&&c.control) try{await B.action?.setBadgeText({text:'↑'});}catch{}
  }catch{}
}
// One persistent WebSocket per configured path, held simultaneously:
// direct (companion, loopback/LAN/tailnet) is preferred, relay (owner's
// Cloudflare Worker) is the fallback. Agents use whichever endpoint they
// paired with; neither path blocks the other. Keepalive ping/pong every
// 20s while a lease/command/screencast is live measures RTT per link
// and detects dead sockets (no pong in 55s => close + reconnect with
// backoff); idle sends no keepalive and the worker sleeps. Commands
// serialize across links so two
// agents on different paths never interleave input; interrupt bypasses
// the queue so it can halt a running script.
const tracker=new PL.TransportTracker();
let inFlight=0;
const wakeActive=()=>!!podLease.current()||inFlight>0||
  [...screencasts.values()].some(s=>s.running);
const transportStatus=()=>({...tracker.summary(),
  wake:{keepalive:'lease-only',active:wakeActive(),inFlight}});
const links={
  direct:{ws:null,connecting:false,backoff:1000,pingSeq:0,lastPongAt:0,pongSeen:false,timer:null},
  relay:{ws:null,connecting:false,backoff:1000,pingSeq:0,lastPongAt:0,pongSeen:false,timer:null},
};
let toolChain=Promise.resolve();
function dispatchTool(cmd){
  inFlight++;
  const done=p=>p.finally(()=>{inFlight--;});
  if(cmd.tool==='browser_interrupt')return done(runTool(cmd));
  const run=toolChain.then(()=>runTool(cmd));
  toolChain=run.catch(()=>{});
  return done(run);
}
function pingLink(path){
  const l=links[path];
  if(!l.ws||l.ws.readyState!==1)return;
  l.lastPingAt=Date.now();
  // Dead-socket close only once this peer has proved it pongs: an
  // older relay that never answers ping must not be churned.
  if(l.pongSeen&&l.lastPongAt&&Date.now()-l.lastPongAt>55000){try{l.ws.close();}catch{}return;}
  try{l.ws.send(JSON.stringify({type:'__bp_ping',seq:++l.pingSeq,t:Date.now(),
    rttMs:tracker.summary()[path].rttMs}));}catch{}
}
// Wake discipline: interval/alarm pings only while lease/work live.
// Idle: no ping, worker sleeps; alarm still reconnects dropped sockets
// and connect/auth sends one RTT ping. Tradeoff, named: first command
// after long idle may wait for the <=1min alarm reconnect.
function pingLinks(){
  const active=wakeActive();
  for(const path of ['direct','relay']){
    const l=links[path];
    if(PL.keepaliveDue({leaseActive:active,lastPingAt:l.lastPingAt||0,now:Date.now()}))
      pingLink(path);
  }
}
async function startLink(path,cand,c){
  const l=links[path];
  if(l.ws||l.connecting)return;
  l.connecting=true;
  try{
    let url;
    if(path==='relay'){
      c=await ensureIdentity(c);
      const roomParam=encodeURIComponent(c.room);
      const reg=await fetch(`${cand.url}/register?room=${roomParam}`,{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:c.deviceSecret})});
      if(!reg.ok)throw new Error('relay register '+reg.status);
      url=cand.url.replace(/^http/,'ws')+`/ext?room=${roomParam}&device=${encodeURIComponent(c.deviceSecret)}`;
    }else{
      url=cand.url.replace(/^http/,'ws')+'/bridge/ws';
    }
    const sock=new WebSocket(url);
    l.ws=sock;
    sock.onopen=()=>{
      if(l.ws!==sock)return;
      l.backoff=1000;l.lastPongAt=Date.now();l.pongSeen=false;
      if(path==='direct'){
        // Secret as first message, never in the URL. Online only after ack.
        try{sock.send(JSON.stringify({type:'__bp_auth',secret:c.secret,path:'direct'}));}catch{}
      }else{
        tracker.setOnline(path,true);refreshCapture();pingLink(path);
      }
    };
    sock.onmessage=async e=>{
      let msg;try{msg=JSON.parse(e.data);}catch{return;}
      if(msg.type==='__bp_pong'){
        l.lastPongAt=Date.now();l.pongSeen=true;
        if(Number.isFinite(msg.t))tracker.recordRtt(path,Date.now()-msg.t);
        return;
      }
      if(msg.type==='__bp_auth_ok'){tracker.setOnline(path,true);refreshCapture();pingLink(path);return;}
      if(msg.type==='__bp_auth_error'){try{sock.close();}catch{}return;}
      let out;
      try{out={id:msg.id,result:await dispatchTool(msg)};}
      catch(err){out={id:msg.id,error:String(err.message||err)};}
      try{if(l.ws===sock&&sock.readyState===1)sock.send(JSON.stringify(out));}catch{}
    };
    sock.onclose=()=>{
      if(l.ws!==sock)return;
      l.ws=null;tracker.setOnline(path,false);
      clearTimeout(l.timer);
      l.timer=setTimeout(connectLinks,l.backoff);
      l.backoff=Math.min(30000,l.backoff*2);
    };
    sock.onerror=()=>{try{sock.close();}catch{}};
  }catch(e){
    clearTimeout(l.timer);
    l.timer=setTimeout(connectLinks,l.backoff);
    l.backoff=Math.min(30000,l.backoff*2);
  }finally{l.connecting=false;}
}
async function connectLinks(){
  const c=await cfg();
  const cands=PL.transportCandidates(c);
  for(const path of ['direct','relay']){
    const cand=cands.find(x=>x.path===path);
    if(cand)startLink(path,cand,c);
    else if(links[path].ws){try{links[path].ws.close();}catch{}links[path].ws=null;tracker.setOnline(path,false);}
  }
}
// Auto-permission resume/ask (owner opt-in, set when the owner saves
// their relay/companion in the popup): granted => reconnect links;
// grant missing (update added a permission, site access narrowed) =>
// open options once per 6h for the owner's click — Chrome requires a
// user gesture for permissions.request, never bypassed here.
async function autoPermission(){
  try{
    const c=await cfg();
    const man=B.runtime.getManifest();
    const granted=B.permissions?.contains
      ? await B.permissions.contains({permissions:man.permissions||[],origins:man.host_permissions||[]})
      : true;
    const action=PL.autoPermissionAction({optIn:!!c.autoPermission,paused:!!c.paused,
      configured:!!((c.relay&&c.room)||c.secret),granted,lastAskAt:c.autoPermissionAskAt||0});
    if(action==='resume')connectLinks();
    else if(action==='ask'){
      await B.storage.local.set({autoPermissionAskAt:Date.now()});
      try{B.action?.setBadgeText({text:'!'});}catch{}
      B.runtime.openOptionsPage?.();
    }
  }catch{}
}
B.runtime.onInstalled.addListener(()=>{connectLinks();autoPermission();});
B.runtime.onStartup.addListener(()=>{connectLinks();autoPermission();});
connectLinks();
autoPermission();
setInterval(pingLinks,20000);
B.alarms?.create('browserpod-relay-keepalive',{periodInMinutes:1});
B.alarms?.create('browserpod-update-check',{periodInMinutes:1440});
B.alarms?.onAlarm.addListener(a=>{connectLinks();pingLinks();
  if(a.name==='browserpod-update-check')checkUpdate();});
B.storage.onChanged.addListener((ch,area)=>{
  if(area!=='local')return;
  if(ch.relay||ch.room||ch.deviceSecret||ch.companion||ch.secret||ch.mode){
    for(const path of ['direct','relay']){
      try{links[path].ws?.close();}catch{}
      links[path].ws=null;links[path].backoff=1000;tracker.setOnline(path,false);
    }
  }
  connectLinks(); // popup Save wakes a slept worker
});
