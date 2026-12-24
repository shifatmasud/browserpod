// Test-only local relay: same RelayCore + routes as relay/worker.mjs, over a
// minimal zero-dependency WebSocket server so e2e can run without Cloudflare.
// This is NOT a product path — shipped default is extension + the owner's
// Cloudflare Worker relay; the local companion remains optional.
import http from 'node:http'; import crypto from 'node:crypto';
import { RelayCore } from '../relay/relay-core.mjs';

function wsAccept(key){return crypto.createHash('sha1')
  .update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');}
function sendFrame(sock,text){
  const data=Buffer.from(text); const len=data.length;
  let head;
  if(len<126){head=Buffer.from([0x81,len]);}
  else if(len<65536){head=Buffer.alloc(4);head[0]=0x81;head[1]=126;head.writeUInt16BE(len,2);}
  else{head=Buffer.alloc(10);head[0]=0x81;head[1]=127;head.writeBigUInt64BE(BigInt(len),2);}
  sock.write(Buffer.concat([head,data]));
}
export function createRelayHarness({timeoutMs=20000}={}){
  const mem=new Map();
  const core=new RelayCore({get:async k=>mem.get(k),put:async(k,v)=>mem.set(k,v)},{timeoutMs});
  const srv=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://x');
    const send=(code,o)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(o));};
    let raw=''; for await(const ch of req)raw+=ch;
    let b={}; try{b=JSON.parse(raw||'{}');}catch{}
    try{
      if(u.pathname==='/register')return send(200,await core.registerDevice(b.secret||''));
      if(u.pathname==='/pair/code')return send(200,await core.newPairingCode(b.secret||''));
      if(u.pathname==='/pair')return send(200,await core.pair(b.code,b.name,b.scopes));
      if(u.pathname==='/revoke')return send(200,await core.revoke(b.secret||'',b.id));
      if(u.pathname==='/pause')return send(200,await core.setPaused(b.secret||'',b.paused));
      if(u.pathname==='/status')return send(200,await core.status(b.secret||''));
      if(u.pathname==='/activity/clear')return send(200,await core.clearActivity(b.secret||''));
      if(u.pathname==='/health')return send(200,{ok:true,extensionOnline:!!core.ext});
      if(u.pathname==='/mcp'){
        const token=(req.headers.authorization||'').replace(/^Bearer /,'');
        const client=await core.clientFor(token);
        if(!client)return send(401,{jsonrpc:'2.0',id:b.id??null,error:{code:-32000,message:'unauthorized: pair first'}});
        const out=await core.mcp(b,token);
        if(out===null){res.writeHead(202);return res.end();}
        return send(200,out);
      }
      return send(404,{error:'not found'});
    }catch(e){return send(401,{error:String(e.message||e)});}
  });
  srv.on('upgrade',async(req,sock)=>{
    const u=new URL(req.url,'http://x');
    const secret=u.searchParams.get('device')||'';
    if(u.pathname!=='/ext'||!await core.deviceOk(secret)){sock.destroy();return;}
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      +`Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
    const detach=core.attachExtension(m=>{try{sendFrame(sock,m);}catch{}});
    let buf=Buffer.alloc(0), frags=[];
    sock.on('data',chunk=>{
      buf=Buffer.concat([buf,chunk]);
      while(true){
        if(buf.length<2)return;
        const fin=buf[0]&0x80, op=buf[0]&0x0f, masked=buf[1]&0x80;
        let len=buf[1]&0x7f, off=2;
        if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);off=4;}
        else if(len===127){if(buf.length<10)return;len=Number(buf.readBigUInt64BE(2));off=10;}
        const maskOff=off; if(masked)off+=4;
        if(buf.length<off+len)return;
        let payload=buf.subarray(off,off+len);
        if(masked){const mask=buf.subarray(maskOff,maskOff+4);
          payload=Buffer.from(payload.map((x,i)=>x^mask[i%4]));}
        buf=buf.subarray(off+len);
        if(op===8){detach();sock.end();return;}
        if(op===9){sock.write(Buffer.from([0x8a,0]));continue;}
        if(op===1||op===0){frags.push(payload);
          if(fin){const text=Buffer.concat(frags).toString();frags=[];
            try{core.onExtensionMessage(JSON.parse(text));}catch{}}}
      }
    });
    sock.on('close',detach); sock.on('error',detach);
  });
  return {srv,core,
    listen:(port=0,host='127.0.0.1')=>new Promise(r=>srv.listen(port,host,()=>r(srv.address())))};
}
