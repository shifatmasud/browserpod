import test from 'node:test'; import assert from 'node:assert';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createServer, TOOLS } from '../companion/server.mjs';

async function setup(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret',timeoutMs:5000,pollTimeoutMs:150});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  // fake extension: answer every poll
  let stop=false; const seen=[];
  (async()=>{ while(!stop){ try{
    const r=await fetch(base+'/bridge/poll',{headers:{'x-browserpod-bridge':'test-secret'}});
    const cmd=await r.json(); if(cmd.id){ seen.push(cmd);
      await fetch(base+'/bridge/result',{method:'POST',headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},
        body:JSON.stringify({id:cmd.id,result:{ok:true,tool:cmd.tool,echo:cmd.tool==='browser_type'?{typedLength:cmd.args.text.length}:cmd.args}})}); }
  }catch{ await new Promise(r=>setTimeout(r,50)); } } })();
  const pair=async(scopes)=>{ // owner approves scopes on the code first (bridge secret)
    await fetch(base+'/bridge/pairing/rotate',{method:'POST',headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},body:JSON.stringify({scopes})});
    const r=await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),name:'test-agent',scopes})}); return r.json();};
  const rpc=async(token,method,params)=>{const r=await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,Accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}); return {status:r.status,body:await r.json().catch(()=>null)};};
  return {app,base,pair,rpc,seen,close:()=>{stop=true;app.srv.close();}};
}
test('pairing rotates code, bad code refused',async()=>{
  const {app,base,pair,close}=await setup(); const before=app.pairingCode();
  const bad=await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'000000'})});
  assert.equal(bad.status,401);
  const ok=await pair(['browser:read']); assert.ok(ok.token); assert.notEqual(app.pairingCode(),before); close();
});
test('unauthenticated MCP refused, origin guard',async()=>{
  const {base,close}=await setup();
  const r=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
  assert.equal(r.status,403); close();
});
test('initialize, tools/list scoped, tools/call roundtrip via extension bridge',async()=>{
  const {pair,rpc,close}=await setup(); const {token}=await pair(['browser:read','browser:control']);
  const init=await rpc(token,'initialize',{protocolVersion:'2025-06-18'});
  assert.equal(init.body.result.serverInfo.name,'browserpod');
  const list=await rpc(token,'tools/list');
  const names=list.body.result.tools.map(t=>t.name);
  assert.ok(names.includes('browser_snapshot')&&names.includes('browser_click'));
  assert.ok(!names.includes('browser_evaluate')&&!names.includes('browser_cookies')); // gated scopes hidden
  const call=await rpc(token,'tools/call',{name:'browser_tabs',arguments:{}});
  assert.match(call.body.result.content[0].text,/browser_tabs/); close();
});
test('evaluate scope enforced even if called directly',async()=>{
  const {pair,rpc,close}=await setup(); const {token}=await pair(['browser:control']);
  const r=await rpc(token,'tools/call',{name:'browser_evaluate',arguments:{script:'1+1'}});
  assert.match(r.body.error.message,/scope_required/); close();
});
test('typed text never recorded in activity log',async()=>{
  const {app,pair,rpc,close}=await setup(); const {token}=await pair(['browser:control']);
  await rpc(token,'tools/call',{name:'browser_type',arguments:{text:'hunter2-secret'}});
  const dump=JSON.stringify(app.state.activity);
  assert.ok(!dump.includes('hunter2')); assert.match(dump,/textLength/); close();
});
test('pause kill switch refuses tools, revoke removes client',async()=>{
  const {app,base,pair,rpc,close}=await setup(); const {token}=await pair(['browser:read']);
  await fetch(base+'/bridge/pause',{method:'POST',headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},body:JSON.stringify({paused:true})});
  const r=await rpc(token,'tools/call',{name:'browser_tabs',arguments:{}});
  assert.match(r.body.error.message,/paused/);
  await fetch(base+'/admin/revoke',{method:'POST',headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},body:JSON.stringify({all:true})});
  assert.equal(app.state.clients.length,0); close();
});
test('pairing: origin guard, backoff + code rotation on failed attempts',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret',pairMaxFails:3});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  const before=app.pairingCode();
  const evil=await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},
    body:JSON.stringify({code:before})});
  assert.equal(evil.status,403);
  await Promise.all([0,1,2].map(()=>fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:'000000'})})));
  assert.notEqual(app.pairingCode(),before); // rotated after 3 failures
  const ok=await (await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),scopes:['browser:read']})})).json();
  assert.ok(ok.token); app.srv.close();
});
test('timed-out queued command is never delivered to the extension',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret',timeoutMs:300,pollTimeoutMs:150});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  const {token}=await (await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),scopes:['browser:read']})})).json();
  // mark extension online without holding a poll open, so the next command is queued
  await fetch(base+'/bridge/result',{method:'POST',
    headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},body:'{"id":"warmup"}'});
  const r=await (await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'browser_tabs',arguments:{}}})})).json();
  assert.match(r.result.content[0].text,/extension_timeout/);
  // extension reconnects: must not receive the stale command
  const poll=await (await fetch(base+'/bridge/poll',{headers:{'x-browserpod-bridge':'test-secret'}})).json();
  assert.equal(poll.id,null); app.srv.close();
});
test('abandoned long-poll waiter does not blackhole commands',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret',timeoutMs:1000,pollTimeoutMs:1000});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  const {token}=await (await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),scopes:['browser:read']})})).json();
  const ac=new AbortController();
  const dead=fetch(base+'/bridge/poll',{headers:{'x-browserpod-bridge':'test-secret'},signal:ac.signal}).catch(()=>null);
  await new Promise(r=>setTimeout(r,50)); ac.abort(); await dead;
  await new Promise(r=>setTimeout(r,50));
  const live=fetch(base+'/bridge/poll',{headers:{'x-browserpod-bridge':'test-secret'}}).then(async res=>{
    const cmd=await res.json();
    if(cmd.id)await fetch(base+'/bridge/result',{method:'POST',
      headers:{'x-browserpod-bridge':'test-secret','Content-Type':'application/json'},
      body:JSON.stringify({id:cmd.id,result:{ok:true}})});
    return cmd;
  });
  await new Promise(r=>setTimeout(r,50));
  const r=await (await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'browser_tabs',arguments:{}}})})).json();
  assert.equal(r.result.isError,false,JSON.stringify(r));
  const cmd=await live; assert.equal(cmd.tool,'browser_tabs');
  app.srv.close();
});
test('tool catalog covers full control surface',()=>{
  const names=TOOLS.map(t=>t.name);
  for(const n of ['browser_tabs','browser_navigate','browser_screenshot','browser_click','browser_type','browser_key',
    'browser_scroll','browser_snapshot','browser_evaluate','browser_network','browser_console','browser_downloads','browser_cookies'])
    assert.ok(names.includes(n),n);
});

test('default full access: fresh code grants read+write, never gated evaluate',async()=>{
  const {app,base,close}=await setup();
  const r=await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),name:'greedy',scopes:['browser:control','browser:evaluate']})});
  const out=await r.json(); assert.deepEqual(out.scopes,['browser:control']); close();});

test('direct persistent WS: auth, keepalive pong, dispatch preferred over poll, RTT status',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret',timeoutMs:5000});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  const {token}=await (await fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({code:app.pairingCode(),scopes:['browser:read','browser:control']})})).json();
  const ws=new WebSocket(`ws://127.0.0.1:${addr.port}/bridge/ws`);
  const inbox=[]; const waiters=[];
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);inbox.push(m);
    for(let i=waiters.length-1;i>=0;i--)if(waiters[i](m))waiters.splice(i,1);});
  const next=pred=>new Promise((res,rej)=>{const hit=inbox.find(pred);if(hit)return res(hit);
    const t=setTimeout(()=>rej(new Error('ws wait timeout')),4000);
    waiters.push(m=>{if(pred(m)){clearTimeout(t);res(m);return true}return false});});
  await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',rej);});
  ws.send(JSON.stringify({type:'__bp_auth',secret:'wrong'}));
  const denied=await next(m=>m.type==='__bp_auth_error');
  assert.ok(denied);
  ws.close();
  // Fresh socket with the right secret becomes the direct link.
  const ws2=new WebSocket(`ws://127.0.0.1:${addr.port}/bridge/ws`);
  const inbox2=[];const waiters2=[];
  ws2.addEventListener('message',e=>{const m=JSON.parse(e.data);inbox2.push(m);
    if(m.id&&m.tool)ws2.send(JSON.stringify({id:m.id,result:{ok:true,tool:m.tool,via:'direct'}}));
    for(let i=waiters2.length-1;i>=0;i--)if(waiters2[i](m))waiters2.splice(i,1);});
  const next2=pred=>new Promise((res,rej)=>{const hit=inbox2.find(pred);if(hit)return res(hit);
    const t=setTimeout(()=>rej(new Error('ws2 wait timeout')),4000);
    waiters2.push(m=>{if(pred(m)){clearTimeout(t);res(m);return true}return false});});
  await new Promise((res,rej)=>{ws2.addEventListener('open',res);ws2.addEventListener('error',rej);});
  ws2.send(JSON.stringify({type:'__bp_auth',secret:'test-secret',path:'direct'}));
  const ok=await next2(m=>m.type==='__bp_auth_ok');
  assert.equal(ok.path,'direct');
  ws2.send(JSON.stringify({type:'__bp_ping',seq:3,t:1234,rttMs:5}));
  const pong=await next2(m=>m.type==='__bp_pong');
  assert.equal(pong.seq,3);assert.equal(pong.t,1234);
  const rpc=async(name)=>{const r=await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}})});
    return r.json();};
  const call=await rpc('browser_tabs');
  assert.match(call.result.content[0].text,/direct/);
  const status=JSON.parse((await rpc('browser_status')).result.content[0].text);
  assert.equal(status.transport.path,'direct');
  assert.equal(status.transport.mode,'companion_direct');
  assert.equal(status.transport.direct.online,true);
  assert.equal(status.transport.direct.rttMs,5);
  assert.equal(status.extensionOnline,true);
  const health=await (await fetch(base+'/health')).json();
  assert.equal(health.transport.path,'direct');
  ws2.close();
  await new Promise(r=>setTimeout(r,50));
  const status2=JSON.parse((await rpc('browser_status')).result.content[0].text);
  assert.equal(status2.transport.direct.online,false);
  app.srv.close();
});
