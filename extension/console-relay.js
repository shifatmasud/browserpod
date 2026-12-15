// Firefox only (isolated-world content script): bridges MAIN-world postMessage
// from console-hook.js to the background worker via runtime.sendMessage.
window.addEventListener('message',e=>{
  if(e.source!==window||!e.data||!e.data.__browserpodConsole)return;
  try{(globalThis.browser||chrome).runtime.sendMessage(
    {__bpConsole:true,type:e.data.type,text:e.data.text,at:e.data.at});}catch{}
});
