// Cloudflare Worker: separate relay, default path; local companion remains an optional alternative.
// Routes: GET / /health | POST /register /pair/code /pair /revoke /pause /status /activity/clear | GET /ext (WSS) | POST /mcp
// One Durable Object per deviceId (room). Free plan: DO SQLite + WS hibernation.
import {RelayCore} from './relay-core.mjs';
const CORS={
  'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Methods':'POST,GET,OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type,Authorization,x-browserpod-device,x-browserpod-room',
  'Access-Control-Max-Age':'86400',
};
const ROOM_RE=/^[a-zA-Z0-9-]{8,64}$/;
const json=(o,status=200)=>Response.json(o,{status,headers:CORS});
const decoder=new TextDecoder();
export class BrowserPodRoom{
  constructor(state,env={}){this.env=env;
    this.state=state;
    this.core=new RelayCore({get:k=>state.storage.get(k),put:(k,v)=>state.storage.put(k,v)},{sentryDsn:env.BROWSERPOD_SENTRY_DSN||env.SENTRY_DSN||''});
    this.activeWs=null;
    this.activeDetach=null;
    // Hibernation: re-attach surviving accepted socket after DO eviction.
    const existing=state.getWebSockets();
    if(existing.length)this.attach(existing[existing.length-1]);
  }
  attach(ws){
    if(this.activeWs&&this.activeWs!==ws){try{this.activeWs.close(1000,'replaced')}catch{}}
    this.activeWs=ws;
    this.activeDetach=this.core.attachExtension(m=>{try{ws.send(m)}catch{}});
  }
  detachSocket(ws){
    if(this.activeWs===ws){this.activeDetach?.();this.activeWs=null;this.activeDetach=null;}
  }
  webSocketMessage(ws,message){
    if(this.activeWs!==ws)this.attach(ws);
    try{
      const text=typeof message==='string'?message:decoder.decode(message);
      this.core.onExtensionMessage(JSON.parse(text));
    }catch{}
  }
  webSocketClose(ws){this.detachSocket(ws);}
  webSocketError(ws){this.detachSocket(ws);}
  async fetch(req){const u=new URL(req.url);
    const body=async()=>{try{return await req.json()}catch{return{}}};
    try{
      if(u.pathname==='/ext'){
        if((req.headers.get('Upgrade')||'').toLowerCase()!=='websocket')return json({error:'ws_required'},426);
        const secret=req.headers.get('x-browserpod-device')||u.searchParams.get('device')||'';
        if(!await this.core.deviceOk(secret))return json({error:'device_auth'},401);
        const pair=new WebSocketPair();
        this.state.acceptWebSocket(pair[1]);
        this.attach(pair[1]);
        return new Response(null,{status:101,webSocket:pair[0]});
      }
      if(u.pathname==='/register')return json(await this.core.registerDevice((await body()).secret||''));
      if(u.pathname==='/pair/code'){const b=await body();return json(await this.core.newPairingCode(b.secret||'',b.scopes));}
      if(u.pathname==='/pair'){const b=await body();return json(await this.core.pair(b.code,b.name,b.scopes));}
      if(u.pathname==='/revoke'){const b=await body();return json(await this.core.revoke(b.secret||'',b.id));}
      if(u.pathname==='/pause'){const b=await body();return json(await this.core.setPaused(b.secret||'',b.paused));}
      if(u.pathname==='/mcp'){if(req.method!=='POST')return json({error:'POST JSON-RPC'},405);
        const token=(req.headers.get('authorization')||'').replace(/^Bearer /,'');
        const out=await this.core.mcp(await body(),token);
        if(out===null)return new Response(null,{status:202,headers:CORS});
        return json(out,out.error?.code===-32000?401:200);}
      if(u.pathname==='/status')return json(await this.core.status((await body()).secret||''));
      if(u.pathname==='/activity/clear')return json(await this.core.clearActivity((await body()).secret||''));
      if(u.pathname==='/health')return json({ok:true,extensionOnline:!!this.core.ext,transport:this.core.transportStatus()});
      return json({error:'not found'},404);
    }catch(e){return json({error:String(e.message||e)},401);}}
}
export default{async fetch(req,env){const u=new URL(req.url);
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:CORS});
  if(u.pathname==='/')return json({name:'browserpod-relay',ok:true,setup:'https://github.com/shifatmasud/browserpod#setup'});
  const room=(u.searchParams.get('room')||req.headers.get('x-browserpod-room')||'').trim();
  if(u.pathname==='/health'&&!room)return json({name:'browserpod-relay',ok:true,roomRequiredForStatus:true});
  if(!ROOM_RE.test(room))return json({error:'room_required',hint:'Pass ?room=<id> or x-browserpod-room header (8-64 alphanumeric/hyphen chars).'},400);
  return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);}};
