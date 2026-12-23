// Assembles loadable extension builds in dist/:
//   dist/browserpod-extension  - Chrome (manifest.json)
//   dist/browserpod-firefox    - Firefox (manifest.firefox.json -> manifest.json)
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'..');
const src=path.join(root,'extension');
const out=path.join(root,'dist');

const firefoxOnly=new Set(['console-hook.js','console-relay.js','manifest.firefox.json']);
const copy=(dir,manifest)=>{ fs.rmSync(dir,{recursive:true,force:true}); fs.mkdirSync(dir,{recursive:true});
  for(const f of fs.readdirSync(src)){
    if(f==='manifest.firefox.json'||f===manifest)continue;
    if(manifest==='manifest.firefox.json'&&f==='manifest.json')continue;
    if(manifest==='manifest.json'&&firefoxOnly.has(f))continue;
    fs.cpSync(path.join(src,f),path.join(dir,f),{recursive:true});
  }
  fs.copyFileSync(path.join(src,manifest),path.join(dir,'manifest.json')); };

copy(path.join(out,'browserpod-extension'),'manifest.json');
copy(path.join(out,'browserpod-firefox'),'manifest.firefox.json');
console.log('built dist/browserpod-extension (Chrome) + dist/browserpod-firefox (Firefox)');
