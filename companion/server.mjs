#!/usr/bin/env node
// BrowserPod companion: MCP (Streamable HTTP, JSON-RPC 2.0) <-> extension bridge.
// Direct persistent WebSocket (/bridge/ws) is the preferred data plane;
// long-poll (/bridge/poll) remains for older extensions. Zero dependencies.
// Binds 127.0.0.1 by default; LAN/tailnet direct, Funnel only for discovery.
import http from 'node:http'; import https from 'node:https';
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {createSentry,sentryDsn} from '../shared/sentry.mjs';

const _tab={type:'number'}; const _url={type:'string',format:'uri'}; const _ref={type:'string'}; export const TOOL_SCHEMAS={  browser_status:{type:'object',properties:{},additionalProperties:true},  browser_tabs:{type:'object',properties:{},additionalProperties:true},  browser_snapshot:{type:'object',properties:{tabId:_tab},additionalProperties:true},  browser_screenshot:{type:'object',properties:{tabId:_tab},additionalProperties:true},  browser_console:{type:'object',properties:{tabId:_tab},additionalProperties:true},  browser_network:{type:'object',properties:{tabId:_tab},additionalProperties:true},  browser_downloads:{type:'object',properties:{},additionalProperties:true},  browser_cookies:{type:'object',properties:{url:_url},required:['url'],additionalProperties:true},  browser_navigate:{type:'object',properties:{tabId:_tab,url:_url},required:['url'],additionalProperties:true},  browser_tab_new:{type:'object',properties:{url:_url},additionalProperties:true},  browser_tab_close:{type:'object',properties:{tabId:_tab},required:['tabId'],additionalProperties:true},  browser_tab_focus:{type:'object',properties:{tabId:_tab},required:['tabId'],additionalProperties:true},  browser_click:{type:'object',properties:{tabId:_tab,ref:_ref,x:{type:'number'},y:{type:'number'}},additionalProperties:true},  browser_type:{type:'object',properties:{tabId:_tab,ref:_ref,text:{type:'string'},submit:{type:'boolean'}},required:['text'],additionalProperties:true},  browser_key:{type:'object',properties:{tabId:_tab,key:{type:'string'}},required:['key'],additionalProperties:true},  browser_scroll:{type:'object',properties:{tabId:_tab,ref:_ref,dy:{type:'number'}},additionalProperties:true},  browser_wait:{type:'object',properties:{tabId:_tab,ms:{type:'number'},text:{type:'string'}},additionalProperties:true},  browser_evaluate:{type:'object',properties:{tabId:_tab,script:{type:'string'}},required:['script'],additionalProperties:true}, browser_observe:{type:'object',properties:{tabId:_tab,sinceSeq:{type:'number'}},additionalProperties:true}, browser_run:{type:'object',properties:{tabId:_tab,steps:{type:'array'},sinceSeq:{type:'number'},owner:{type:'string'}},required:['steps'],additionalProperties:true}, browser_interrupt:{type:'object',properties:{tabId:_tab},additionalProperties:true}, browser_screencast:{type:'object',properties:{tabId:_tab,action:{type:'string',enum:['start','stop','frame','status']},quality:{type:'number'}},additionalProperties:true}, }; export const TOOLS = [
 ['browser_status','browser:read','Extension connected?, paused?, tab count, recent activity (typed text never recorded)'],
 ['browser_tabs','browser:read','List tabs {tabId,url,title,active}'],
 ['browser_snapshot','browser:read','Accessibility/DOM snapshot of interactive elements with refs (Playwright-MCP style)'],
 ['browser_screenshot','browser:read','PNG screenshot of tab (CDP Page.captureScreenshot)'],
 ['browser_console','browser:read','Recent console messages for tab'],
 ['browser_network','browser:read','Recent network requests for tab (method,url,status; no bodies)'],
 ['browser_downloads','browser:read','Recent downloads'],
 ['browser_cookies','browser:cookies','Cookies for a URL. Gated scope; values returned only to paired client.'],
 ['browser_navigate','browser:control','Navigate tab (or new tab) to http(s) URL'],
 ['browser_tab_new','browser:control','Open new tab'],
 ['browser_tab_close','browser:control','Close tab'],
 ['browser_tab_focus','browser:control','Focus/activate tab'],
 ['browser_click','browser:control','Click by snapshot ref or x/y (CDP Input)'],
 ['browser_type','browser:control','Type text into ref/focus. Text length logged only, never the text.'],
 ['browser_key','browser:control','Press key/combo e.g. Enter, ctrl+a'],
 ['browser_scroll','browser:control','Scroll by dy or to ref'],
 ['browser_wait','browser:read','Wait ms or until text appears'],
 ['browser_evaluate','browser:evaluate','Run JS in page main world. Gated scope, off unless paired with it.'],
 ['browser_observe','browser:read','PodLink state plane: DOM/AX snapshot once, then seq diffs (pass sinceSeq); stale seq resyncs'],
 ['browser_run','browser:control','PodLink control plane: local script of semantic intents (tap/type/key/scroll/navigate/wait/assert/read) under lease, one result'],
 ['browser_interrupt','browser:control','PodLink presence: revoke lease, halt running script, stop screencast, hide cursor'],
 ['browser_screencast','browser:control','PodLink video plane: CDP screencast start/stop/frame/status, ack-immediate drop-old latest JPEG'],
].map(([name,scope,description])=>({name,scope,description,
  inputSchema:TOOL_SCHEMAS[name],
  annotations:{readOnlyHint:scope==='browser:read',destructiveHint:scope!=='browser:read',openWorldHint:true}}));

const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
export function createState(dir){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'state.json');
  let s={clients:[],paused:false,activity:[]};
  try{s={...s,...JSON.parse(fs.readFileSync(file,'utf8'))}}catch{}
  const save=()=>fs.writeFileSync(file,JSON.stringify(s,null,2),{mode:0o600});
  return {s,save,file};
}
export function createServer(opts={}){
  const sentry=opts.sentry||createSentry({dsn:sentryDsn(process.env)});
  const dir=opts.stateDir||process.env.BROWSERPOD_STATE||path.join(process.env.HOME||'.','.browserpod');
  const {s,save}=createState(dir);
  let pairingCode=String(crypto.randomInt(100000,1000000)); let pairFails=0;
  const ALL_SCOPES=['browser:read','browser:control','browser:evaluate','browser:cookies'];
  // Owner-approved scopes bound to the current pairing code; default
  // read+write full access like DroidPod. Owner can rotate a narrower
  // code (bridge secret) or set BROWSERPOD_PAIRING_SCOPES at startup.
  const FULL=['browser:read','browser:control'];
  let pairingScopes=(opts.pairingScopes||(process.env.BROWSERPOD_PAIRING_SCOPES||FULL.join(',')).split(',')).map(x=>String(x).trim()).filter(x=>ALL_SCOPES.includes(x));
  if(!pairingScopes.length)pairingScopes=[...FULL];
  const bridgeSecret=opts.bridgeSecret||process.env.BROWSERPOD_BRIDGE_SECRET||crypto.randomBytes(24).toString('hex');
  let extOnline=0; const pending=new Map(); let queue=[]; const waiters=[];
  // Direct persistent link (extension -> companion WebSocket). Preferred
  // over long-poll whenever online; keepalive ping/pong carries RTT.
  let directSend=null; const direct={online:false,rttMs:null,lastSeenAt:null,since:null};
  const transportStatus=()=>({mode:'companion_direct',port_rule:'Companion mode: direct persistent link preferred, poll fallback. No relay route here; use transport.path exactly, never invent a port.',path:direct.online?'direct':(Date.now()-extOnline<35000?'poll':null),
    preferred:direct.online?'direct':(Date.now()-extOnline<35000?'poll':null),
    direct:{...direct},relay:null});
  const deliver=cmd=>{
    if(directSend){ try{directSend(JSON.stringify(cmd));return;}catch{directSend=null;direct.online=false;} }
    while(waiters.length){ const w=waiters.shift(); if(w(cmd))return; } queue.push(cmd); };
  const log=(tool,scope,outcome,extra={})=>{s.activity=[{at:new Date().toISOString(),tool,scope,outcome,...extra},...s.activity].slice(0,200);save();};
  const auth=req=>{const t=(req.headers.authorization||'').replace(/^Bearer /,'');if(!t)return null;
    const h=Buffer.from(sha(t));
    for(const c of s.clients){ if(typeof c.tokenHash!=='string')continue;
      const b=Buffer.from(c.tokenHash);
      if(b.length===h.length&&crypto.timingSafeEqual(b,h))return c; }
    return null;};
  const dispatch=(tool,args)=>new Promise((resolve,reject)=>{
    if(!directSend && Date.now()-extOnline>35000 && !waiters.length) return reject(new Error('extension_offline: open Chrome with BrowserPod extension enabled'));
    const id=crypto.randomUUID(); pending.set(id,{resolve,reject});
    deliver({id,tool,args});
    setTimeout(()=>{if(pending.delete(id))reject(new Error('extension_timeout'))},opts.timeoutMs||30000);
  });
  const rpc=async(msg,client)=>{
    const reply=(result)=>({jsonrpc:'2.0',id:msg.id,result});
    const err=(code,message)=>({jsonrpc:'2.0',id:msg.id,error:{code,message}});
    if(msg.id===undefined)return null; // notifications get 202, no response body
    if(msg.method==='initialize')return reply({protocolVersion:msg.params?.protocolVersion||'2025-06-18',
      capabilities:{tools:{}},serverInfo:{name:'browserpod',version:'0.2.7'},instructions:'Current network mode: Companion direct. Direct persistent link preferred, poll fallback; no relay route here. Check browser_status.transport.mode and transport.path; never invent a port.'});
    if(msg.method==='ping')return reply({});
    if(msg.method==='tools/list')return reply({tools:TOOLS.filter(t=>client.scopes.includes(t.scope)||
      (t.scope==='browser:read'&&client.scopes.includes('browser:control'))).map(({scope,...t})=>t)});
    if(msg.method==='tools/call'){
      const name=msg.params?.name,args=msg.params?.arguments||{};
      const tool=TOOLS.find(t=>t.name===name); if(!tool)return err(-32602,'unknown tool '+name);
      const ok=client.scopes.includes(tool.scope)||(tool.scope==='browser:read'&&client.scopes.includes('browser:control'));
      if(!ok)return err(-32001,`scope_required: ${tool.scope}`);
      if(s.paused)return err(-32002,'paused: owner kill switch is on');
      const extra=name==='browser_type'?{textLength:(args.text||'').length}:name==='browser_run'?{steps:Array.isArray(args.steps)?args.steps.length:0}:{};
      try{
        let out;
        if(name==='browser_status')out={extensionOnline:direct.online||Date.now()-extOnline<35000,paused:s.paused,transport:transportStatus(),
          clients:s.clients.map(c=>({name:c.name,scopes:c.scopes})),recentActivity:s.activity.slice(0,5)};
        else out=await dispatch(name,args);
        log(name,tool.scope,'ok',extra);
        const content=out&&out.__image?[{type:'image',data:out.__image,mimeType:out.__mime||'image/png'},
          {type:'text',text:JSON.stringify({...out,__image:undefined,__mime:undefined})}]:[{type:'text',text:JSON.stringify(out)}];
        return reply({content,isError:false});
      }catch(e){log(name,tool.scope,'error',extra);return reply({content:[{type:'text',text:String(e.message||e)}],isError:true});}
    }
    return err(-32601,'method not found '+msg.method);
  };
  const send=(res,code,obj,headers={})=>{const b=obj===undefined?'':JSON.stringify(obj);
    res.writeHead(code,{'Content-Type':'application/json',...headers});res.end(b);};
  const body=req=>new Promise(r=>{let d='',done=false;const fin=v=>{if(!done){done=true;r(v)}};
    req.on('data',c=>{d+=c;if(d.length>5e6)req.destroy()});
    req.on('end',()=>{try{fin(JSON.parse(d||'{}'))}catch{fin(null)}});
    req.on('error',()=>fin(null)); req.on('close',()=>fin(null));});
  const handler=async(req,res)=>{
    const u=new URL(req.url,'http://x');
    // DNS-rebinding guard (MCP spec): reject browser origins except extension pages.
    // /pair is covered too: a foreign-origin page can otherwise reach it with a
    // simple (no-preflight) POST and brute-force the owner code.
    const origin=req.headers.origin;
    if(origin&&!/^chrome-extension:\/\//.test(origin)&&(u.pathname==='/mcp'||u.pathname==='/pair'))
      return send(res,403,{error:'origin_forbidden'});
    if(u.pathname==='/.well-known/oauth-protected-resource')return send(res,200,
      {resource:'/mcp',authorization_servers:[],bearer_methods_supported:['header'],
       scopes_supported:['browser:read','browser:control','browser:evaluate','browser:cookies']});
    if(u.pathname==='/health')return send(res,200,{ok:true,extensionOnline:direct.online||Date.now()-extOnline<35000,paused:s.paused,transport:transportStatus()});
    if(u.pathname==='/pair'&&req.method==='POST'){const b=await body(req);
      if(s.paused)return send(res,423,{error:'paused'});
      const codeOk=b&&typeof b.code==='string'&&b.code.length===pairingCode.length
        &&crypto.timingSafeEqual(Buffer.from(b.code),Buffer.from(pairingCode));
      if(!codeOk){pairFails++;const delay=Math.min(5000,pairFails*250);
        if(pairFails>=(opts.pairMaxFails||10)){pairFails=0;
          pairingCode=String(crypto.randomInt(100000,1000000));
          console.log('[browserpod] pairing code rotated after failed attempts; new code:',pairingCode);}
        await new Promise(r=>setTimeout(r,delay));
        return send(res,401,{error:'bad_pairing_code'});}
      pairFails=0;
      if(b.scopes!==undefined&&!Array.isArray(b.scopes))return send(res,400,{error:'scopes_must_be_array'});
      const requested=(Array.isArray(b.scopes)&&b.scopes.length?b.scopes:FULL).filter(x=>ALL_SCOPES.includes(x));
      let scopes=requested.filter(x=>pairingScopes.includes(x));
      if(!scopes.length)scopes=pairingScopes.filter(x=>FULL.includes(x));
      const token=crypto.randomBytes(32).toString('hex');
      s.clients.push({id:crypto.randomUUID(),name:String(b.name||'agent').slice(0,60),scopes,tokenHash:sha(token),at:Date.now()});save();
      pairingCode=String(crypto.randomInt(100000,1000000)); pairingScopes=[...FULL]; // rotate + reset to default full access after every pairing
      console.log('[browserpod] paired client; new pairing code:',pairingCode);
      return send(res,200,{token,scopes,mcp:'/mcp'});}
    if(u.pathname.startsWith('/bridge/')){
      if(req.headers['x-browserpod-bridge']!==bridgeSecret)return send(res,401,{error:'bridge_auth'});
      extOnline=Date.now();
    if(u.pathname==='/bridge/pairing/rotate'&&req.method==='POST'){const b=await body(req);pairingCode=String(crypto.randomInt(100000,1000000));pairFails=0;const ok=Array.isArray(b?.scopes)?b.scopes.filter(x=>ALL_SCOPES.includes(x)):[];pairingScopes=ok.length?ok:[...FULL];console.log('[browserpod] pairing code rotated by owner; new code:',pairingCode);return send(res,200,{pairing_code:pairingCode,scopes:pairingScopes});}
      if(u.pathname==='/bridge/poll'){let cmd=queue.shift();
        while(cmd&&!pending.has(cmd.id))cmd=queue.shift(); // drop commands that already timed out
        if(cmd)return send(res,200,cmd);
        return new Promise(resolve=>{let done=false,timer=null;
          const finish=()=>{if(!done){done=true;if(timer)clearTimeout(timer);resolve()}};
          const w=c=>{
            if(done||res.destroyed||res.writableEnded){finish();return false}
            try{send(res,200,c);finish();return true}catch{finish();return false}
          };
          waiters.push(w);
          res.on('close',()=>{const i=waiters.indexOf(w);if(i>=0){waiters.splice(i,1);finish()}});
          timer=setTimeout(()=>{const i=waiters.indexOf(w);if(i>=0){waiters.splice(i,1);
            try{send(res,200,{id:null})}catch{}}
            finish()},opts.pollTimeoutMs||25000);});}
      if(u.pathname==='/bridge/result'&&req.method==='POST'){const b=await body(req);
        const p=b&&pending.get(b.id); if(p){pending.delete(b.id); b.error?p.reject(new Error(b.error)):p.resolve(b.result);}
        return send(res,202);}
      if(u.pathname==='/bridge/pause'&&req.method==='POST'){const b=await body(req);s.paused=!!b?.paused;save();return send(res,200,{paused:s.paused});}
if(u.pathname==='/bridge/activity/clear'&&req.method==='POST'){s.activity=[];save();return send(res,200,{activity:0});}
if(u.pathname==='/bridge/status'){ // owner UI only (bridge secret): no tokens, no typed text
        return send(res,200,{version:'0.2.7',pairing_code:pairingCode,paused:s.paused,extensionOnline:direct.online||Date.now()-extOnline<35000,transport:transportStatus(),
          clients:s.clients.map(c=>({id:c.id,name:c.name,scopes:c.scopes,at:c.at})),
          activity:s.activity.slice(0,20).map(a=>({at:a.at,tool:a.tool,scope:a.scope,outcome:a.outcome,
            ...(a.textLength!==undefined?{textLength:a.textLength}:{})})),
          sentry:{configured:sentry.configured}});}
    }
if(u.pathname==='/mcp'){
      if(req.method==='GET')return send(res,405,{error:'no server-initiated stream; POST JSON-RPC'});
      const client=auth(req); if(!client)return send(res,401,{error:'unauthorized: pair first (POST /pair with owner code)'},
        {'WWW-Authenticate':'Bearer resource_metadata="/.well-known/oauth-protected-resource"'});
      const msg=await body(req); if(!msg||msg.jsonrpc!=='2.0')return send(res,400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'parse error'}});
      const out=await rpc(msg,client); if(out===null)return send(res,202); return send(res,200,out);
    }
    if(u.pathname==='/admin/revoke'&&req.method==='POST'){ // localhost-only owner action via bridge secret
      if(req.headers['x-browserpod-bridge']!==bridgeSecret)return send(res,401,{error:'bridge_auth'});
      const b=await body(req); s.clients=b?.all?[]:s.clients.filter(c=>b?.id?c.id!==b.id:c.name!==b?.name); save();
      return send(res,200,{clients:s.clients.length});}
    return send(res,404,{error:'not found'});
  };

  // --- Direct persistent WebSocket (RFC 6455, zero deps) -----------------
  // Extension connects outbound (loopback/LAN/tailnet, no relay hop),
  // authenticates with the bridge secret as its first message (never in
  // the URL), then holds ONE socket: commands down, results up, keepalive
  // ping/pong every ~20s with measured RTT reported back.
  const wsAcceptKey=key=>crypto.createHash('sha1')
    .update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const wsFrame=(opcode,payload)=>{
    const data=Buffer.isBuffer(payload)?payload:Buffer.from(String(payload));
    let head;
    if(data.length<126){head=Buffer.alloc(2);head[1]=data.length;}
    else if(data.length<65536){head=Buffer.alloc(4);head[1]=126;head.writeUInt16BE(data.length,2);}
    else{head=Buffer.alloc(10);head[1]=127;head.writeBigUInt64BE(BigInt(data.length),2);}
    head[0]=0x80|opcode;return Buffer.concat([head,data]);
  };
  const handleUpgrade=(req,socket)=>{
    const u=new URL(req.url,'http://x');
    if(u.pathname!=='/bridge/ws'){socket.destroy();return;}
    const key=req.headers['sec-websocket-key'];
    if(!key){socket.destroy();return;}
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'+
      'Connection: Upgrade\r\nSec-WebSocket-Accept: '+wsAcceptKey(key)+'\r\n\r\n');
    socket.setNoDelay(true);
    let authed=false,buf=Buffer.alloc(0),frags=[];
    const sendText=t=>{if(!socket.destroyed)socket.write(wsFrame(1,t));};
    const close=()=>{try{socket.write(wsFrame(8,''));}catch{} socket.destroy();};
    const authTimer=setTimeout(()=>{if(!authed)close();},5000);
    const onMessage=text=>{
      let msg;try{msg=JSON.parse(text);}catch{return;}
      if(!authed){
        const given=Buffer.from(String(msg?.secret||'')),want=Buffer.from(bridgeSecret);
        if(msg?.type==='__bp_auth'&&given.length===want.length&&crypto.timingSafeEqual(given,want)){
          authed=true;clearTimeout(authTimer);extOnline=Date.now();
          directSend=sendText;
          direct.online=true;direct.since=Date.now();direct.lastSeenAt=Date.now();
          sendText(JSON.stringify({type:'__bp_auth_ok',path:'direct'}));
          // Drain anything queued for long-poll before the direct link landed.
          let cmd=queue.shift();
          while(cmd){if(pending.has(cmd.id))sendText(JSON.stringify(cmd));cmd=queue.shift();}
        }else{sendText(JSON.stringify({type:'__bp_auth_error'}));setTimeout(close,10);}
        return;
      }
      extOnline=Date.now();direct.lastSeenAt=Date.now();
      if(msg?.type==='__bp_ping'){
        if(Number.isFinite(msg.rttMs))direct.rttMs=Math.round(msg.rttMs);
        sendText(JSON.stringify({type:'__bp_pong',seq:msg.seq??null,t:msg.t??null,serverAt:Date.now()}));
        return;
      }
      const p=msg&&pending.get(msg.id);
      if(p){pending.delete(msg.id);msg.error?p.reject(new Error(msg.error)):p.resolve(msg.result);}
    };
    socket.on('data',chunk=>{
      buf=Buffer.concat([buf,chunk]);
      for(;;){
        if(buf.length<2)return;
        const fin=!!(buf[0]&0x80),opcode=buf[0]&0x0f,masked=!!(buf[1]&0x80);
        let len=buf[1]&0x7f,off=2;
        if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);off=4;}
        else if(len===127){if(buf.length<10)return;len=Number(buf.readBigUInt64BE(2));off=10;}
        if(len>10*1024*1024){close();return;}
        const maskOff=off; if(masked)off+=4;
        if(buf.length<off+len)return;
        let payload=buf.subarray(off,off+len);
        if(masked){const mask=buf.subarray(maskOff,maskOff+4);
          payload=Buffer.from(payload.map((b,i)=>b^mask[i%4]));}
        buf=buf.subarray(off+len);
        if(opcode===8){close();return;}
        if(opcode===9){if(!socket.destroyed)socket.write(wsFrame(10,payload));continue;}
        if(opcode===10)continue;
        if(opcode===1||opcode===2||opcode===0){
          frags.push(payload);
          if(fin){const full=Buffer.concat(frags);frags=[];onMessage(full.toString('utf8'));}
        }
      }
    });
    const drop=()=>{clearTimeout(authTimer);
      if(directSend===sendText){directSend=null;direct.online=false;direct.since=null;}};
    socket.on('close',drop);socket.on('error',drop);
  };
  const guarded=(req,res)=>{handler(req,res).catch(e=>{
    console.error('[browserpod] request handler error:',e);sentry.capture(e,{tool:'handler'});
    if(res.headersSent){res.destroy();return}
    try{send(res,500,{error:'internal_error'})}catch{}
  })};
  const srv=(opts.tls?https.createServer(opts.tls,guarded):http.createServer(guarded));
  srv.on('upgrade',handleUpgrade);
  return {srv,pairingCode:()=>pairingCode,bridgeSecret,state:s,
    listen:(port=8765,host='127.0.0.1')=>new Promise(r=>srv.listen(port,host,()=>r(srv.address())))};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const port=Number(process.env.PORT||8765);
  const tls=process.env.BROWSERPOD_TLS_CERT?{cert:fs.readFileSync(process.env.BROWSERPOD_TLS_CERT),
    key:fs.readFileSync(process.env.BROWSERPOD_TLS_KEY)}:null;
  const app=createServer({tls});
  const addr=await app.listen(port,process.env.HOST||'127.0.0.1');
  console.log(`[browserpod] MCP ${tls?'https':'http'}://${addr.address}:${addr.port}/mcp`);
  console.log('[browserpod] pairing code (owner only, rotates after pairing):',app.pairingCode());
  console.log('[browserpod] extension bridge secret (paste in extension popup):',app.bridgeSecret);
  const loopback=/^(127\.|::1$|\[?::1\]?|localhost$)/.test(addr.address);
  if(tls||!loopback){
    console.log(`[browserpod] ${tls?'TLS on':'WARNING: no TLS'} - ${addr.address} is ${loopback?'loopback':'network-reachable'}; /mcp, /pair and the bridge run over ${tls?'HTTPS':'plaintext HTTP'}.`);
  }
  if(!tls&&loopback)
    console.log('[browserpod] public HTTPS: tailscale funnel '+port+'  -> https://<host>.<tailnet>.ts.net/mcp');
}
