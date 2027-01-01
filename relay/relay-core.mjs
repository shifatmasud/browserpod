// BrowserPod Worker relay core — transport-agnostic; default path, companion stays optional.
// One Durable Object per owner device. Extension holds outbound WSS;
// agents POST MCP JSON-RPC with Bearer token obtained via pairing code.
import {createSentry} from '../shared/sentry.mjs';
const enc=new TextEncoder();
export async function sha256hex(s){const b=await crypto.subtle.digest('SHA-256',enc.encode(s));
  return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}
export const TOOLS=[
 ['browser_status','browser:read'],['browser_tabs','browser:read'],['browser_snapshot','browser:read'],
 ['browser_screenshot','browser:read'],['browser_console','browser:read'],['browser_network','browser:read'],
 ['browser_downloads','browser:read'],['browser_wait','browser:read'],
 ['browser_navigate','browser:control'],['browser_tab_new','browser:control'],['browser_tab_close','browser:control'],
 ['browser_tab_focus','browser:control'],['browser_click','browser:control'],['browser_type','browser:control'],
 ['browser_key','browser:control'],['browser_scroll','browser:control'],
 ['browser_cookies','browser:cookies'],['browser_evaluate','browser:evaluate'],
 ['browser_observe','browser:read'],['browser_run','browser:control'],
 ['browser_interrupt','browser:control'],['browser_screencast','browser:control'],
].map(([name,scope])=>({name,scope,inputSchema:{type:'object',properties:{},additionalProperties:true}}));
const FULL=['browser:read','browser:control']; // default read+write like DroidPod; evaluate/cookies stay gated extras
const SCOPES=['browser:read','browser:control','browser:evaluate','browser:cookies'];
const rand=(n)=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,'0')).join('');
const eq=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;};

export class RelayCore{
  // store: {get(k),put(k,v)} async KV (DO storage in prod, Map in tests)
  constructor(store,{now=()=>Date.now(),timeoutMs=30000,sentry=null,sentryDsn=''}={}){this.store=store;this.now=now;this.timeoutMs=timeoutMs;this.sentry=sentry||createSentry({dsn:sentryDsn});
    this.ext=null;this.pending=new Map();this.pairFails=0;this.transport={path:'relay',online:false,rttMs:null,lastSeenAt:null,since:null};}
  async state(){return (await this.store.get('state'))||{deviceHash:null,clients:[],paused:false,activity:[],pair:null};}
  async save(s){await this.store.put('state',s);}
  // First claim wins: extension generates device secret locally, registers hash.
  async registerDevice(secret){const s=await this.state();const h=await sha256hex(secret);
    if(s.deviceHash&&!eq(s.deviceHash,h))throw new Error('device_already_claimed');
    s.deviceHash=h;await this.save(s);return{ok:true};}
  async deviceOk(secret){const s=await this.state();
    return !!s.deviceHash&&eq(s.deviceHash,await sha256hex(secret||''));}
  // Owner approves scopes when minting the code (device secret required);
  // default is read+write full access like DroidPod. Agent never grants itself gated extras at /pair.
  async newPairingCode(secret,scopes){if(!await this.deviceOk(secret))throw new Error('device_auth');
    const s=await this.state();const code=String(100000+Math.floor(Math.random()*900000));
    const approved=(Array.isArray(scopes)&&scopes.length?scopes:FULL).filter(x=>SCOPES.includes(x));
    s.pair={codeHash:await sha256hex(code),exp:this.now()+5*60_000,scopes:approved.length?approved:FULL};this.pairFails=0;await this.save(s);
    return{code,expiresInSec:300,scopes:s.pair.scopes};}
  async pair(code,name,scopes){const s=await this.state();
    const ok=s.pair&&this.now()<s.pair.exp&&eq(s.pair.codeHash,await sha256hex(String(code||'')));
    if(!ok){if(++this.pairFails>=10){s.pair=null;await this.save(s);}throw new Error('bad_pairing_code');}
    const approved=Array.isArray(s.pair.scopes)&&s.pair.scopes.length?s.pair.scopes:FULL;
    const requested=(Array.isArray(scopes)&&scopes.length?scopes:FULL).filter(x=>SCOPES.includes(x));
    let granted=requested.filter(x=>approved.includes(x));
    if(!granted.length)granted=approved.filter(x=>FULL.includes(x));
    const token=rand(32);
    s.clients.push({id:rand(8),name:String(name||'agent').slice(0,60),scopes:granted,tokenHash:await sha256hex(token),at:this.now()});
    s.pair=null;await this.save(s);return{token,scopes:granted};}
  async clientFor(token){if(!token)return null;const h=await sha256hex(token);const s=await this.state();
    return s.clients.find(c=>eq(c.tokenHash,h))||null;}
  async revoke(secret,id){if(!await this.deviceOk(secret))throw new Error('device_auth');
    const s=await this.state();s.clients=id?s.clients.filter(c=>c.id!==id):[];await this.save(s);
    return{clients:s.clients.length};}
  async status(secret){if(!await this.deviceOk(secret))throw new Error('device_auth');
    const s=await this.state();
    return{version:'0.2.7',paused:s.paused,extensionOnline:!!this.ext,transport:this.transportStatus(),
      clients:s.clients.map(c=>({id:c.id,name:c.name,scopes:c.scopes})),
      activity:s.activity,sentry:{configured:this.sentry.configured}};}
  async clearActivity(secret){if(!await this.deviceOk(secret))throw new Error('device_auth');
    const s=await this.state();s.activity=[];await this.save(s);return{activity:0};}
  async setPaused(secret,paused){if(!await this.deviceOk(secret))throw new Error('device_auth');
    const s=await this.state();s.paused=!!paused;await this.save(s);return{paused:s.paused};}
  attachExtension(send){this.ext=send;
    this.transport={...this.transport,online:true,since:this.now(),lastSeenAt:this.now()};
    return()=>{if(this.ext===send){this.ext=null;
      this.transport={...this.transport,online:false,since:null};}};}
  transportStatus(){return{mode:'cloud_relay',port_rule:'Cloud relay mode: relay route only here. Direct companion is a different endpoint; use transport.path exactly, never invent a port.',...this.transport,online:!!this.ext};}
  onExtensionMessage(msg){
    // Keepalive: extension pings every ~20s with its last measured RTT;
    // pong echoes seq/t so it can measure the next one. Never a command.
    if(msg&&msg.type==='__bp_ping'){
      this.transport={path:'relay',online:true,since:this.transport.since||this.now(),
        rttMs:Number.isFinite(msg.rttMs)?Math.round(msg.rttMs):this.transport.rttMs,
        lastSeenAt:this.now()};
      try{this.ext?.(JSON.stringify({type:'__bp_pong',seq:msg.seq??null,t:msg.t??null,serverAt:this.now()}));}catch{}
      return;
    }
    const p=this.pending.get(msg.id);if(!p)return;
    this.pending.delete(msg.id);msg.error?p.reject(new Error(msg.error)):p.resolve(msg.result);}
  dispatch(tool,args){if(!this.ext)return Promise.reject(new Error('extension_offline'));
    const id=rand(8);return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});
      this.ext(JSON.stringify({id,tool,args}));
      setTimeout(()=>{if(this.pending.delete(id))reject(new Error('extension_timeout'));},this.timeoutMs);});}
  async mcp(msg,token){const client=await this.clientFor(token);
    const reply=result=>({jsonrpc:'2.0',id:msg.id,result});
    const err=(code,message)=>({jsonrpc:'2.0',id:msg.id,error:{code,message}});
    if(!client)return err(-32000,'unauthorized: pair first');
    if(msg.id===undefined)return null;
    if(msg.method==='initialize')return reply({protocolVersion:msg.params?.protocolVersion||'2025-06-18',
      capabilities:{tools:{}},serverInfo:{name:'browserpod',version:'0.2.7'},instructions:'Current network mode: Cloud relay. Relay route only here; direct companion is a different endpoint. Check browser_status.transport.mode and transport.path; never invent a port.'});
    if(msg.method==='ping')return reply({});
    const allowed=t=>client.scopes.includes(t.scope)||(t.scope==='browser:read'&&client.scopes.includes('browser:control'));
    if(msg.method==='tools/list')return reply({tools:TOOLS.filter(allowed).map(({scope,...t})=>t)});
    if(msg.method==='tools/call'){const name=msg.params?.name,args=msg.params?.arguments||{};
      const tool=TOOLS.find(t=>t.name===name);if(!tool)return err(-32602,'unknown tool '+name);
      if(!allowed(tool))return err(-32001,'scope_required: '+tool.scope);
      const s=await this.state();if(s.paused)return err(-32002,'paused');
      try{const out=name==='browser_status'
          ?{extensionOnline:!!this.ext,paused:s.paused,version:'0.2.7',transport:this.transportStatus(),clients:s.clients.map(c=>({name:c.name,scopes:c.scopes})),recentActivity:s.activity.slice(0,20)}
          :await this.dispatch(name,args);
        s.activity=[{at:new Date(this.now()).toISOString(),tool:name,scope:tool.scope,outcome:'ok',
          ...(name==='browser_type'?{textLength:(args.text||'').length}:{})},...s.activity].slice(0,200);
        await this.save(s);
        const content=out&&out.__image?[{type:'image',data:out.__image,mimeType:out.__mime||'image/png'},
          {type:'text',text:JSON.stringify({...out,__image:undefined,__mime:undefined})}]:[{type:'text',text:JSON.stringify(out)}];
        return reply({content,isError:false});
      }catch(e){this.sentry.capture(e,{tool:name});s.activity=[{at:new Date(this.now()).toISOString(),tool:name,scope:tool.scope,outcome:'error'},...s.activity].slice(0,200);
        await this.save(s);
        return reply({content:[{type:'text',text:String(e.message||e)}],isError:true});}}
    return err(-32601,'method not found '+msg.method);}
}
