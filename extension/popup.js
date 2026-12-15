const $=id=>document.getElementById(id);
// Plain-http companions on non-loopback hosts are unreachable from extension
// pages in both browsers: Firefox upgrades the requests to HTTPS (loopback
// exempt), Chrome enforces CORS on them. Warn at the point of configuration
// instead of retrying forever in the background.
const insecureRemoteHttp=url=>{ try{const u=new URL(url);
  if(u.protocol!=='http:')return false;
  const h=u.hostname;
  return !(h==='localhost'||h.endsWith('.localhost')||h==='[::1]'||h==='::1'||/^127\.\d+\.\d+\.\d+$/.test(h));
}catch{return false} };
const updateWarning=()=>{
  $('warn').textContent=insecureRemoteHttp($('companion').value)
    ?'Plain http on a non-loopback host is unreachable from extension pages - Firefox upgrades it to HTTPS, Chrome blocks it as CORS. Use http://127.0.0.1 (e.g. an ssh -L tunnel) or a real HTTPS URL.'
    :'';};
chrome.storage.local.get({companion:'http://127.0.0.1:8765',secret:'',paused:false},c=>{
  $('companion').value=c.companion;$('secret').value=c.secret;
  $('pause').textContent=c.paused?'Resume':'Pause';updateWarning();});
$('companion').addEventListener('input',updateWarning);
$('save').onclick=async()=>{await chrome.storage.local.set({companion:$('companion').value.replace(/\/$/,''),secret:$('secret').value});
  updateWarning();
  $('msg').textContent='Saved. Reload extension if it was idle.';};
$('pause').onclick=async()=>{const c=await chrome.storage.local.get({paused:false,companion:'',secret:''});
  const paused=!c.paused;await chrome.storage.local.set({paused});
  $('pause').textContent=paused?'Resume':'Pause';
  try{await fetch(c.companion+'/bridge/pause',{method:'POST',headers:{'x-browserpod-bridge':c.secret,'Content-Type':'application/json'},body:JSON.stringify({paused})});}catch{}
  $('msg').textContent=paused?'Paused: agent refused.':'Resumed.';};
