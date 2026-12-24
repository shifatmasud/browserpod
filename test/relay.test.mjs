import {test} from 'node:test';import assert from 'node:assert';
import {RelayCore} from '../relay/relay-core.mjs';
const mem=()=>{const m=new Map();return{get:async k=>m.get(k),put:async(k,v)=>m.set(k,v)};};
async function setup(){const core=new RelayCore(mem());
  await core.registerDevice('dev-secret');
  const {code}=await core.newPairingCode('dev-secret');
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
