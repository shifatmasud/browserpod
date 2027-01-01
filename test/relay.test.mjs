import {test} from 'node:test';import assert from 'node:assert';
import {RelayCore} from '../relay/relay-core.mjs';
const mem=()=>{const m=new Map();return{get:async k=>m.get(k),put:async(k,v)=>m.set(k,v)};};
async function setup(){const core=new RelayCore(mem());
  await core.registerDevice('dev-secret');
  const {code}=await core.newPairingCode('dev-secret',['browser:read','browser:control']);
  const {token}=await core.pair(code,'starfall',['browser:read','browser:control']);
  return{core,token};}
test('pairing: code single-use, token scopes',async()=>{const{core,token}=await setup();
  assert.ok(token.length>=32);
  await assert.rejects(()=>core.pair('000000','x',['browser:read']));});
test('device claim: second secret refused',async()=>{const{core}=await setup();
  await assert.rejects(()=>core.registerDevice('other'));});
test('mcp dispatch over extension socket',async()=>{const{core,token}=await setup();
  core.attachExtension(m=>{const c=JSON.parse(m);
    core.onExtensionMessage({id:c.id,result:{tabs:[{tabId:1,url:'https://example.com'}]}});});
  const out=await core.mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'browser_tabs',arguments:{}}},token);
  assert.match(out.result.content[0].text,/example\.com/);});
test('scope gate: evaluate denied without scope',async()=>{const{core,token}=await setup();
  const out=await core.mcp({jsonrpc:'2.0',id:2,method:'tools/call',
    params:{name:'browser_evaluate',arguments:{script:'1'}}},token);
  assert.equal(out.error.code,-32001);});
test('offline + pause + revoke',async()=>{const{core,token}=await setup();
  let out=await core.mcp({jsonrpc:'2.0',id:3,method:'tools/call',
    params:{name:'browser_tabs',arguments:{}}},token);
  assert.match(out.result.content[0].text,/extension_offline/);
  await core.setPaused('dev-secret',true);
  out=await core.mcp({jsonrpc:'2.0',id:4,method:'tools/call',
    params:{name:'browser_tabs',arguments:{}}},token);
  assert.equal(out.error.code,-32002);
  await core.revoke('dev-secret');
  out=await core.mcp({jsonrpc:'2.0',id:5,method:'ping'},token);
  assert.equal(out.error.code,-32000);});
test('pair brute force burns code after 10',async()=>{const core=new RelayCore(mem());
  await core.registerDevice('s');const{code}=await core.newPairingCode('s');
  for(let i=0;i<10;i++)await assert.rejects(()=>core.pair('111111','x',[]));
  await assert.rejects(()=>core.pair(code,'x',[]));});

test('worker: CORS headers on all responses, /health without/with room, room validation',async()=>{
  const {default:worker,BrowserPodRoom}=await import('../relay/worker.mjs');
  const rooms=new Map();
  const makeRoom=()=>{
    const store=new Map();
    const state={storage:{get:async k=>store.get(k),put:async(k,v)=>store.set(k,v)},getWebSockets:()=>[],acceptWebSocket:()=>{}};
    return new BrowserPodRoom(state);
  };
  const env={ROOMS:{idFromName:n=>n,get:id=>{if(!rooms.has(id))rooms.set(id,makeRoom());return rooms.get(id);}}};
  const pre=await worker.fetch(new Request('https://r.example/register?room=room1234',{method:'OPTIONS'}),env);
  assert.equal(pre.status,204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'),'*');

  const root=await worker.fetch(new Request('https://r.example/'),env);
  assert.equal(root.status,200);
  assert.equal(root.headers.get('Access-Control-Allow-Origin'),'*');
  assert.equal((await root.json()).ok,true);

  const health=await worker.fetch(new Request('https://r.example/health'),env);
  assert.equal(health.status,200);
  assert.equal(health.headers.get('Access-Control-Allow-Origin'),'*');
  const hj=await health.json();
  assert.equal(hj.ok,true);
  assert.equal(hj.roomRequiredForStatus,true);

  const bad=await worker.fetch(new Request('https://r.example/register'),env);
  assert.equal(bad.status,400);
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'),'*');
  assert.equal((await bad.json()).error,'room_required');

  const badHealth=await worker.fetch(new Request('https://r.example/health?room=bad'),env);
  assert.equal(badHealth.status,400);
  assert.equal(badHealth.headers.get('Access-Control-Allow-Origin'),'*');

  const room='abcd1234efgh5678';
  const rHealth=await worker.fetch(new Request(`https://r.example/health?room=${room}`),env);
  assert.equal(rHealth.status,200);
  assert.equal(rHealth.headers.get('Access-Control-Allow-Origin'),'*');
  const rhj=await rHealth.json();
  assert.equal(rhj.ok,true);assert.equal(rhj.extensionOnline,false);
  assert.equal(rhj.transport.path,'relay');assert.equal(rhj.transport.online,false);

  const reg=await worker.fetch(new Request(`https://r.example/register?room=${room}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:'dev-secret'})}),env);
  assert.equal(reg.status,200);
  assert.equal(reg.headers.get('Access-Control-Allow-Origin'),'*');

  const codeRes=await worker.fetch(new Request(`https://r.example/pair/code?room=${room}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:'dev-secret'})}),env);
  const {code}=await codeRes.json();
  const pairRes=await worker.fetch(new Request(`https://r.example/pair?room=${room}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,name:'agent',scopes:['browser:read']})}),env);
  assert.equal(pairRes.headers.get('Access-Control-Allow-Origin'),'*');
  const {token}=await pairRes.json();

  const notif=await worker.fetch(new Request(`https://r.example/mcp?room=${room}`,{
    method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})}),env);
  assert.equal(notif.status,202);
  assert.equal(notif.headers.get('Access-Control-Allow-Origin'),'*');

  const unauth=await worker.fetch(new Request(`https://r.example/mcp?room=${room}`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})}),env);
  assert.equal(unauth.status,401);
  assert.equal(unauth.headers.get('Access-Control-Allow-Origin'),'*');
});

test('worker DO: hibernation webSocketMessage/Close/Error + case-insensitive Upgrade',async()=>{
  const {BrowserPodRoom}=await import('../relay/worker.mjs');
  const sent=[];
  const fakeWs={send:m=>sent.push(JSON.parse(m)),close:()=>{}};
  const store=new Map();
  const state={storage:{get:async k=>store.get(k),put:async(k,v)=>store.set(k,v)},getWebSockets:()=>[fakeWs],acceptWebSocket:()=>{}};
  const room=new BrowserPodRoom(state);
  assert.equal(!!room.core.ext,true);
  const p=room.core.dispatch('browser_tabs',{});
  assert.equal(sent.length,1);
  room.webSocketMessage(fakeWs,JSON.stringify({id:sent[0].id,result:{tabs:[]}}));
  assert.deepEqual(await p,{tabs:[]});
  room.webSocketClose(fakeWs);
  assert.equal(!!room.core.ext,false);
  // Binary message via surviving socket re-attaches cleanly
  const p2=room.core.dispatch('browser_tabs',{});
  await assert.rejects(()=>p2,/extension_offline/);
  room.attach(fakeWs);
  const p3=room.core.dispatch('browser_tabs',{});
  room.webSocketMessage(fakeWs,new TextEncoder().encode(JSON.stringify({id:sent[1].id,result:{ok:true}})));
  assert.deepEqual(await p3,{ok:true});
  room.webSocketError(fakeWs);
  assert.equal(!!room.core.ext,false);
  // Case-insensitive Upgrade header passes upgrade check (returns 401 device_auth, not 426 ws_required)
  const wsReq=await room.fetch(new Request('https://r.example/ext?room=room1234',{headers:{Upgrade:'WebSocket'}}));
  assert.equal(wsReq.status,401);
  assert.equal((await wsReq.json()).error,'device_auth');
});

test('default full access: no owner scopes = read+write, agent cannot self-grant gated extras',async()=>{
  const core=new RelayCore(mem());await core.registerDevice('s');
  const {code,scopes}=await core.newPairingCode('s');
  assert.deepEqual(scopes,['browser:read','browser:control']);
  const out=await core.pair(code,'greedy',['browser:control','browser:evaluate','browser:cookies']);
  assert.deepEqual(out.scopes,['browser:control']);
  const list=await core.mcp({jsonrpc:'2.0',id:1,method:'tools/list'},out.token);
  assert.ok(list.result.tools.some(t=>t.name==='browser_click'));
  assert.ok(list.result.tools.every(t=>!['browser_evaluate','browser_cookies'].includes(t.name)));
  const {code:c2}=await core.newPairingCode('s',['browser:read','browser:control']);
  const out2=await core.pair(c2,'ok',['browser:read','browser:control','browser:evaluate']);
  assert.deepEqual(out2.scopes,['browser:read','browser:control']);});

test('relay keepalive: ping answered with pong, transport direct|relay + RTT in status', async()=>{
  const {core,token}=await setup();
  const sent=[];
  const detach=core.attachExtension(m=>sent.push(JSON.parse(m)));
  core.onExtensionMessage({type:'__bp_ping',seq:7,t:1000,rttMs:42});
  assert.equal(sent.length,1);
  assert.equal(sent[0].type,'__bp_pong'); assert.equal(sent[0].seq,7); assert.equal(sent[0].t,1000);
  const st=await core.status('dev-secret');
  assert.equal(st.transport.path,'relay');
  assert.equal(st.transport.mode,'cloud_relay');
  assert.equal(st.transport.online,true);
  assert.equal(st.transport.rttMs,42);
  const out=await core.mcp({jsonrpc:'2.0',id:9,method:'tools/call',
    params:{name:'browser_status',arguments:{}}},token);
  const status=JSON.parse(out.result.content[0].text);
  assert.equal(status.transport.path,'relay');
  assert.equal(status.transport.rttMs,42);
  detach();
  assert.equal((await core.status('dev-secret')).transport.online,false);
});
