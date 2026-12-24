// Cloudflare Worker: separate relay, default path; local companion remains an optional alternative.
// Routes: POST /register /pair/code /pair /revoke /pause | GET /ext (WSS) | POST /mcp
// One Durable Object per deviceId (room). Free plan: DO SQLite + WS hibernation.
import {RelayCore} from './relay-core.mjs';
export class BrowserPodRoom{
  constructor(state){this.state=state;
    this.core=new RelayCore({get:k=>state.storage.get(k),put:(k,v)=>state.storage.put(k,v)});
    // Hibernation: re-attach surviving sockets after DO eviction.
    for(const ws of state.getWebSockets())this.wire(ws);}
  wire(ws){const detach=this.core.attachExtension(m=>{try{ws.send(m)}catch{}});
    ws.addEventListener('message',e=>{try{this.core.onExtensionMessage(JSON.parse(e.data))}catch{}});
    ws.addEventListener('close',detach);ws.addEventListener('error',detach);}
  async fetch(req){const u=new URL(req.url);const j=(o,c=200)=>Response.json(o,{status:c});
    const body=async()=>{try{return await req.json()}catch{return{}}};
    try{
      if(u.pathname==='/ext'){if(req.headers.get('Upgrade')!=='websocket')return j({error:'ws_required'},426);
        const secret=req.headers.get('x-browserpod-device')||u.searchParams.get('device')||'';
        if(!await this.core.deviceOk(secret))return j({error:'device_auth'},401);
        const pair=new WebSocketPair();this.state.acceptWebSocket(pair[1]);this.wire(pair[1]);
        return new Response(null,{status:101,webSocket:pair[0]});}
      if(u.pathname==='/register')return j(await this.core.registerDevice((await body()).secret||''));
      if(u.pathname==='/pair/code')return j(await this.core.newPairingCode((await body()).secret||''));
      if(u.pathname==='/pair'){const b=await body();return j(await this.core.pair(b.code,b.name,b.scopes));}
      if(u.pathname==='/revoke'){const b=await body();return j(await this.core.revoke(b.secret||'',b.id));}
      if(u.pathname==='/pause'){const b=await body();return j(await this.core.setPaused(b.secret||'',b.paused));}
      if(u.pathname==='/mcp'){if(req.method!=='POST')return j({error:'POST JSON-RPC'},405);
        const token=(req.headers.get('authorization')||'').replace(/^Bearer /,'');
        const out=await this.core.mcp(await body(),token);
        if(out===null)return new Response(null,{status:202});
        return j(out,out.error?.code===-32000?401:200);}
      if(u.pathname==='/status')return j(await this.core.status((await body()).secret||''));
      if(u.pathname==='/activity/clear')return j(await this.core.clearActivity((await body()).secret||''));
      if(u.pathname==='/health')return j({ok:true,extensionOnline:!!this.core.ext});
      return j({error:'not found'},404);
    }catch(e){return j({error:String(e.message||e)},401);}}
}
export default{async fetch(req,env){const u=new URL(req.url);
  if(req.method==='OPTIONS')return new Response(null,{headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST,GET,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Authorization,x-browserpod-device,x-browserpod-room'}});
  if(u.pathname==='/')return Response.json({name:'browserpod-relay',ok:true,setup:'https://github.com/shifatmasud/browserpod#setup'});
  const room=u.searchParams.get('room')||req.headers.get('x-browserpod-room')||'';
  if(!/^[a-zA-Z0-9-]{8,64}$/.test(room))return Response.json({error:'room_required'},400);
  return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);}};
