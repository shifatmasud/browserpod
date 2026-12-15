import test from 'node:test'; import assert from 'node:assert';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createServer } from '../companion/server.mjs';

async function setup(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browserpod-robust-'));
  const app=createServer({stateDir:dir,bridgeSecret:'test-secret'});
  const addr=await app.listen(0); const base=`http://127.0.0.1:${addr.port}`;
  const pair=body=>fetch(base+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {app,base,pair,close:()=>{app.srv.closeAllConnections?.();app.srv.close()}};
}

test('pair rejects non-array scopes without crashing the companion',async t=>{
  const {app,pair,close}=await setup(); t.after(close);
  const bad=await pair({code:app.pairingCode(),scopes:'browser:read'});
  assert.equal(bad.status,400);
  assert.equal((await bad.json()).error,'scopes_must_be_array');
  const ok=await pair({code:app.pairingCode(),scopes:['browser:read']});
  assert.equal(ok.status,200);
  assert.ok((await ok.json()).token);
  close();
});

test('unexpected handler errors return 500 and keep the server alive',async t=>{
  const {app,base,pair,close}=await setup(); t.after(close);
  const ok=await pair({code:app.pairingCode(),scopes:['browser:read']});
  const {token}=await ok.json();
  app.state.clients[0].scopes=null;
  const r=await fetch(base+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
  assert.equal(r.status,500);
  assert.equal((await r.json()).error,'internal_error');
  const alive=await fetch(base+'/health');
  assert.equal(alive.status,200);
  close();
});
