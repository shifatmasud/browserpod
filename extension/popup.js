const $=id=>document.getElementById(id);
// Firefox upgrades plain-http requests from extension pages to non-loopback
// hosts to HTTPS (secure-context behavior; loopback is exempt). A plaintext
// companion on a LAN/VPN address is therefore unreachable - warn at the
// point of configuration instead of retrying forever in the background.
const isFirefox=typeof globalThis.browser!=='undefined'&&typeof globalThis.browser?.runtime?.getBrowserInfo==='function';
const insecureRemoteHttp=url=>{ try{const u=new URL(url);
  if(u.protocol!=='http:')return false;
  const h=u.hostname;
  return !(h==='localhost'||h.endsWith('.localhost')||h==='[::1]'||h==='::1'||/^127\.\d+\.\d+\.\d+$/.test(h));
}catch{return false} };
const updateWarning=()=>{
  $('warn').textContent=(isFirefox&&insecureRemoteHttp($('companion').value))
    ?'Firefox upgrades plain-http requests to non-loopback hosts to HTTPS - this companion would be unreachable. Use http://127.0.0.1 (e.g. via an ssh -L tunnel) or a real HTTPS URL.'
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
