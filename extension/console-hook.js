// Firefox only (loaded as a MAIN-world content script at document_start).
// Wraps console.* in the page's own realm and posts entries to the isolated
// relay script; the relay forwards them to the background worker.
(()=>{
  if(window.__browserpodHooked)return; window.__browserpodHooked=true;
  const send=(type,args)=>{try{window.postMessage({__browserpodConsole:true,type,
    text:[...args].map(a=>{try{return typeof a==='string'?a:JSON.stringify(a)??String(a);}
      catch{return String(a);}}).join(' ').slice(0,500),
    at:Date.now()},'*');}catch{}};
  for(const k of['log','info','warn','error','debug','trace']){
    const orig=console[k]; if(!orig)continue;
    console[k]=function(...a){send(k,a);return orig.apply(this,a);};}
  window.addEventListener('error',e=>send('error',[e.message||'error']));
  window.addEventListener('unhandledrejection',e=>send('error',['unhandled rejection: '+String(e.reason)]));
})();
