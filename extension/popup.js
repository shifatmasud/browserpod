const $=id=>document.getElementById(id);
chrome.storage.local.get({companion:'http://127.0.0.1:8765',secret:'',paused:false},c=>{
  $('companion').value=c.companion;$('secret').value=c.secret;
  $('pause').textContent=c.paused?'Resume':'Pause';});
$('save').onclick=async()=>{await chrome.storage.local.set({companion:$('companion').value.replace(/\/$/,''),secret:$('secret').value});
  $('msg').textContent='Saved. Reload extension if it was idle.';};
$('pause').onclick=async()=>{const c=await chrome.storage.local.get({paused:false,companion:'',secret:''});
  const paused=!c.paused;await chrome.storage.local.set({paused});
  $('pause').textContent=paused?'Resume':'Pause';
  try{await fetch(c.companion+'/bridge/pause',{method:'POST',headers:{'x-browserpod-bridge':c.secret,'Content-Type':'application/json'},body:JSON.stringify({paused})});}catch{}
  $('msg').textContent=paused?'Paused: agent refused.':'Resumed.';};
