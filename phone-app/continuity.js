// Shared by the desktop dashboard and the installed phone WebView.
window.mountContinuity = function (options) {
  const {phone, unlocked, conversation, restore}=options;
  const JN=phone && window.JarvisNative;
  const native=phone ? window.Capacitor?.Plugins?.Continuity : undefined;
  const base="/api/continuity/";
  const assets=phone||options.compact?"/":base;
  const host=document.createElement("div");
  document.body.append(host);
  const dom=host.attachShadow({mode:"open"});
  const $=selector=>dom.querySelector(selector);
  const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
  const icons={
    air:"M8 12V6a1.5 1.5 0 0 1 3 0v5V3.5a1.5 1.5 0 0 1 3 0V11 5a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7h-1c-3 0-4-1-6-4l-3-5a1.6 1.6 0 0 1 2-2l3 3Z",
    camera:"M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    folder:"M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z",
    desktop:"M3 4h18v13H3zM7 21h10m-5-4v4",
    phone:"M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1M11 19h2",
    file:"M5 2h9l5 5v15H5zM14 2v6h5M8 14h8m-8 4h5",
    note:"M4 5h11M4 11h7M4 17h4M19 7l3 3-10 10-4 1 1-4z",
    tab:"M3 4h18v16H3zM3 9h18M6 6.5h.1m3 0h.1M11 17l6-5m-4 0h4v4",
    clip:"M9 5H5v16h14V5h-4M9 3h6v4H9zM9 12h6M9 16h4",
    link:"M9 15l6-6M7 11l-3 3a4 4 0 0 0 6 6l3-3M17 13l3-3a4 4 0 0 0-6-6l-3 3",
    chat:"M3 4h18v13H9l-6 4zM7 10h.1M12 10h.1M17 10h.1",
    close:"M6 6l12 12M6 18L18 6", next:"M9 5l7 7-7 7",back:"M15 5l-7 7 7 7",
    send:"M3 7h17l-4-4M21 17H4l4 4",task:"M3 12l6 6L21 5",
    music:"M9 17V5l11-2v13M9 9l11-2M9 17a3 3 0 1 1-6 0a3 3 0 1 1 6 0M20 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
    download:"M12 3v13M7 11l5 5 5-5M4 16v5h16v-5",
    alert:"M3 18h18l-3-4V9a6 6 0 1 0-12 0v5zM10 21h4",
  };
  const icon=name=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(icons[name]||icons.send)+'"/></svg>';
  const btn=(act,label,cls="")=>'<button class="'+cls+'" data-act="'+act+'">'+esc(label)+'</button>';
  const tile=(act,label,symbol=act)=>'<button data-act="'+act+'">'+icon(symbol)+esc(label)+'</button>';
  const entry=(act,symbol,title,sub,ref="")=>'<button class="entry" data-act="'+act+'" data-ref="'+esc(ref)+'">'+icon(symbol)+'<span>'+esc(title)+'<small>'+esc(sub)+'</small></span>'+icon("next")+'</button>';
  const row=(...buttons)=>'<div class="row">'+buttons.join("")+'</div>';
  const tabs={send:"Handoff",library:"Shared",media:"Playing",prefs:"Devices"};
  dom.innerHTML='<link rel="stylesheet" href="'+assets+'continuity.css">'+
    (phone?"":'<button id="open-dock" title="Continuity · Alt Shift J" aria-label="Open Continuity" data-act="open">'+icon("send")+'</button>')+
    '<button id="arrival" data-act="arrival" hidden></button>'+
    '<div id="shade" hidden><section id="surface" role="dialog" aria-label="Continuity"><header>'+
    '<button aria-label="Back" data-act="back" id="back">'+icon("back")+'</button><h1>Continuity</h1>'+
    '<button aria-label="Close" data-act="close">'+icon("close")+'</button></header><div id="network" role="status" hidden></div><div id="status" role="status"></div>'+
    '<div id="scroll"><div id="peers"><span id="desktop">'+icon("desktop")+'<b>Laptop</b><small></small></span><canvas></canvas><span id="phone">'+icon("phone")+'<b>Phone</b><small></small></span></div>'+
    '<div class="tools">'+Object.entries(tabs).map(([k,v])=>btn(k,v)).join("")+'</div><div id="pane"></div></div>'+
    '<input type="file" id="file" multiple><input type="file" id="more-files" hidden multiple><input type="file" id="folder-input" webkitdirectory multiple hidden></section></div>';
  const pane=$("#pane"),shade=$("#shade");
  if(options.compact)shade.classList.add("compact");
  let view="send",data={items:[],devices:[]},peerId="",lastActive=0,lastSeen=0;
  let model="",arriving,share,refreshTimer,disposed=false,syncing=false,seq=0,doc,reader,frameId,posted=false;
  let current,actionBusy=false;
  const shown=new Set(),received=new Set();
  const ahead=new Map();
  function prefetch(item){
    if(item.size>32*1024*1024 || !/\.(?:pdf|txt|csv|png|jpe?g|gif|webp|mp4|webm|mp3|wav)$/i.test(item.title))return;
    if(/\.pdf$/i.test(item.title))import(assets+"pdf.js").catch(()=>{});
    ahead.set(item.id,request("data?id="+item.id).then(r=>r.blob()).catch(()=>null));
    setTimeout(()=>ahead.delete(item.id),15000);
  }
  async function fileBytes(id){
    const cached=ahead.get(id);ahead.delete(id);
    const blob=await cached;
    return blob?new Response(blob):request("data?id="+id);
  }
  const group=new AbortController(),signal=group.signal;
  const auth=()=>({base:JN.base,token:JN.token});
  let chosen=false;
  const peer=()=>data.devices.find(d=>d.id===peerId);
  const endpoint=op=>phone?JN.url(base+op):base+op;
  const message=(text="",error=false)=>{
    $("#status").className=error?"error":"";
    $("#status").textContent=text;
  };
  function error(e){message(e?.message||"Check your connection and try again.",true)}
  // Retry discovery only, before any request or file bytes have been sent.
  // Force a new signed probe instead of reusing a negative Android cache entry.
  async function transferLink(){
    if(!phone)return;
    const token=JN.token;
    try{await JN.checkLink?.()}
    catch(e){
      if(!e.discovery||disposed||!unlocked()||JN.token!==token)throw e;
      await JN.checkLink(true);
      if(disposed||!unlocked()||JN.token!==token)throw Error("Session changed. Unlock and try again.");
    }
  }
  async function request(op,body) {
    if(phone){
      if(body?.action==="air"||op.startsWith("data?"))await transferLink();
      else await JN.checkLink?.();
    }
    const headers=phone?JN.headers():{};
    if(body) headers["Content-Type"]="application/json";
    let response;
    try{response=await fetch(endpoint(op),{method:body?"POST":"GET",headers,cache:"no-store",redirect:"error",
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(op.startsWith("data?")||body?.action==="analyzePhoto"?120000:op.startsWith("sync?")?5500:body?.action==="air"?3600:32000)});
    }catch(e){
      if(e.name==="TimeoutError"||e.name==="AbortError")throw Error("Connection timed out. Wait for reconnection, then retry.");
      throw Error(phone?"Laptop unreachable. Check Wi-Fi or Tailscale and open Jarvis on your laptop.":"Local sharing service unreachable. Keep Jarvis running and retry.");
    }
    if(op.startsWith("data?") && response.ok && response.headers.get("content-type")?.includes("octet-stream"))return response;
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result)throw Error(result?.error||(response.status===403?"Pair again in Phone Remote.":"Couldn’t connect. Check Wi-Fi and reopen Jarvis."));
    return result;
  }
  const action=(name,extra)=>request("action",{action:name,peer:peerId,...extra});
  const bridges=window.jarvisBridges({phone,native,JN,$,pane,tabScreen,action,btn,row,message,esc,sendFile,signal});
  function airPeer(){
    if(chosen||peer()?.online||data.devices.length===1)return peer();
    const live=data.devices.filter(d=>d.online);
    if(live.length===1){peerId=live[0].id;badge();return live[0]}
  }
  const air=window.jarvisAir?.({phone,native,JN,$,pane,tabScreen,message,action,options,send,sendFiles,pickFolder,openFile,peer:airPeer,signal,sync});
  function badge(){
    const p=peer();
    for(const side of ["desktop","phone"]){
      const desktop=side==="desktop", el=$("#"+side);
      el.querySelector("b").textContent=desktop?data.host||"Laptop":p?.name||"Phone";
      const online=desktop?Date.now()-lastSeen<7000:p?.online;
      const active=online && data.now-(desktop?data.desktopActive:p?.active)<12000;
      el.querySelector("small").textContent=active?"Active now":online?"Connected":(!p&&!desktop)?"Pair in Remote":"Offline";
      el.classList.toggle("active",active);
    }
  }
  function draw(now){
    if(shade.hidden||disposed||document.hidden||$("#peers").hidden)return;
    const c=$("#peers canvas"),g=c.getContext("2d"),w=c.clientWidth,h=c.clientHeight;
    if(c.width!==w*2 || c.height!==h*2){c.width=w*2;c.height=h*2}
    g.setTransform(2,0,0,2,0,0);g.clearRect(0,0,w,h);
    const reduced=matchMedia("(prefers-reduced-motion:reduce)").matches;
    const phase=reduced?0:now/1200;
    for(let k=0;k<3;k++)for(let i=0;i<32;i++){
      const t=((i+phase*3)%32)/32,a=t*5.6+phase+k*2.094;
      const scale=Math.sin(Math.PI*t),z=.5+.5*Math.cos(a);
      g.fillStyle="rgba(215,229,255,"+(.12+z*.87)*Math.sqrt(scale)+")";
      g.beginPath();g.arc(t*w,h/2+scale*Math.sin(a)*17,.65+z*.98,0,Math.PI*2);g.fill();
    }
    if(!reduced)frameId=requestAnimationFrame(draw);
  }
  function animate(){cancelAnimationFrame(frameId);frameId=requestAnimationFrame(draw)}
  function history(){
    if(!$("#history"))return;
    const cards=data.items.filter(i=>i.peer===peerId && !i.pending &&
      (i.kind==="alert"||i.at && data.now>=i.at+2310||!i.at && i.from==="desktop"&&!phone)).map(i=>{
      const incoming=i.from!==(phone?"phone":"desktop");
      const state=i.received?(i.kind==="file"||i.batch?"Saved in Downloads · Jarvis":"Received on phone"):i.background?"Receiving on phone…":i.savedAs?"Saved in Jarvis files":i.kind==="alert"?"Alert":i.at?(incoming?"Received":"Sent"):"Waiting for phone";
      return entry("read",i.kind,i.title,state+" · "+new Date(i.time).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})+
        (i.size!=null?" · "+(i.size/1048576).toFixed(2)+" MB":""),i.id);
    }).join("");
    const html=cards||"<p>Your shared items will appear here.</p>";
    const list=$("#history");
    if(list.cards!==html){list.cards=html;list.innerHTML=html}
  }
  const groupDownloads=new Map();
  function saveGroup(item,delay=0){
    if(!groupDownloads.has(item.id)){
      const work=(async()=>{
        try{
          await transferLink();
          await native.downloadGroup({...auth(),id:item.id,batch:item.batch,delay});
          return true;
        }catch(e){groupDownloads.delete(item.id);message(e.message,true);return false}
      })();
      groupDownloads.set(item.id,work);
    }
    return groupDownloads.get(item.id);
  }
  function incoming(item) {
    if(!unlocked()||disposed)return;
    arriving=item.id;
    const a=$("#arrival");
    a.textContent=item.savedAs?"Saved in Jarvis files · "+item.savedAs:item.kind==="alert"?item.title:"Received · "+item.title;
    a.hidden=false;
    clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>a.hidden=true,7500);
    if(phone) JN.vibrate(20);
    if(phone && (item.kind==="batch"||item.kind==="folder")){
      a.hidden=true;
      open();read(item.id,true).catch(error);
    }
    if(phone && item.kind==="file"){
      a.hidden=true;
      receiveFile(item,true).catch(error);
    }
    if(phone && item.kind==="link" && !document.hidden){
      request("data?id="+item.id).then(x=>openLink(x.text)).catch(()=>{open();read(item.id).catch(error)});
    }
    if(phone && ["note","chat","clip","task","job"].includes(item.kind)){
      open();read(item.id).catch(error);
    }
  }
  let misses=0;
  async function sync(){
    if(syncing||disposed||document.hidden||options.compact&&shade.hidden||!unlocked())return;
    syncing=true;
    try{
      const start=performance.now();
      const state=await request("sync?active="+Number(document.hasFocus() && Date.now()-lastActive<10000)+"&focus="+Number(document.hasFocus())+"&model="+encodeURIComponent(model));
      if(disposed || !unlocked() || document.hidden)return;
      lastSeen=Date.now();data=state;
      if(misses){misses=0;$("#network").hidden=true}
      if(!peer())peerId=data.devices.length===1?data.devices[0].id:data.devices.filter(d=>d.online).length===1?data.devices.find(d=>d.online).id:"";
      keyboardState();air?.connected?.();
      badge();
      if(view==="send"&&!shade.hidden)history();
      for(const item of data.items){
        if(phone && item.background)continue;
        const mine=item.from===(phone?"phone":"desktop");
        if(item.kind==="alert" && !mine && !received.has(item.id)){
          received.add(item.id);
          if(data.now-item.time<30000)incoming(item);
        }
        if(!item.at||shown.has(item.id))continue;
        shown.add(item.id);
        const delay=item.at-data.now;
        if(delay < -2500)continue;
        if(!phone && item.overlay){
          if(!mine) setTimeout(()=>{const latest=data.items.find(i=>i.id===item.id);if(latest&&!latest.pending)incoming(latest)},Math.max(0,delay+2950));
          continue;
        }
        let landed=false;
        const land=()=>{
          if(landed||document.hidden||!unlocked()||disposed)return;
          const latest=data.items.find(i=>i.id===item.id);
          if(!latest||latest.pending)return;
          landed=true;
          if(!mine)incoming(latest);else if(phone)JN.vibrate(13);
        };
        const at=(start+performance.now())/2+delay;
        if(phone&&!mine&&(item.kind==="file"||item.kind==="batch")){
          if(item.kind==="file"){
            if(!native||!(item.air||item.spatial))prefetch(item);
          }
          else if(native)saveGroup(item,Math.max(0,Math.round(at-performance.now()+2310)));
          setTimeout(land,Math.max(0,at-performance.now()+2310));
        }
        window.jarvisPassage({outgoing:mine,kind:item.kind,air:item.air,spatial:item.spatial,phone,shade,at,complete:land});
      }
    }catch(e){
      if(disposed||document.hidden)return;
      misses++;if($("#typing")){$("#typing").disabled=true;delete $("#typing").dataset.session}
      if(phone&&misses===1)Promise.resolve(JN.checkLink?.(true)).catch(()=>{});
      if(misses>=2||/pair again/i.test(e.message)){
        const note=$("#network");note.hidden=false;
        note.textContent=/pair again/i.test(e.message)?e.message:phone?
          "Reconnecting… Keep Jarvis running on the laptop and check Wi-Fi or Tailscale.":
          "Reconnecting to Jarvis… Check that the laptop service is running.";
        for(const label of dom.querySelectorAll("#peers small"))label.textContent="Reconnecting";
      }
    }
    finally{syncing=false}
  }
  function tabScreen(which){
    air?.leave();
    bridges.stop();
    if(which!=="spatial")stack=[];
    view=which;seq++;const token=seq;
    $("#scroll").scrollTop=0;
    $("#peers").hidden=!(which in tabs);
    $("#back").style.visibility=which==="send"?"hidden":"visible";
    dom.querySelectorAll(".tools button").forEach(x=>x.classList.toggle("selected",x.dataset.act===which));
    pane.innerHTML="<p>Connecting…</p>";
    if(!matchMedia("(prefers-reduced-motion:reduce)").matches) pane.animate([{opacity:0,transform:"translateY(10px)"},{opacity:1,transform:"none"}],{duration:300});
    animate();
    return token;
  }
  function home(){
    tabScreen("send");
    pane.innerHTML=(phone?"":'<button id="drop" data-act="file">'+icon("send")+'<span>Drop files or folders here<small>or click to select · 256 MB per file</small></span></button>')+
      (phone&&native?'<div class="card" id="background-receive"><div class="split"><strong>Background receiving</strong><strong id="background-state">Checking…</strong></div><p>Receive laptop files while Jarvis is minimized or closed.</p><button class="primary" data-act="background" id="background-toggle">Checking status…</button></div>':"")+ 
      '<div id="batch" hidden></div><div id="draft"></div>'+
      '<div class="compose">'+btn("addFiles","＋  Add files")+btn("addFolder","＋  Add folder") + (!phone&&air?btn("liveItem","Grab what I’m viewing"):"")+'</div>'+
      '<div class="grid">'+tile("spatial","Spatial Drop","send")+tile("keyboard","Universal Keyboard","desktop")+'</div>'+
      (air?entry("air","air","Air Handoff","Grab here · release on the other device"):"")+
      '<div class="grid">'+tile("tab",phone?"Get laptop tab":"Send browser tab")+tile("file","Jarvis Drop")+
      tile("context",phone?"Get current item":"Send current item","desktop")+(phone?tile("agent","Computer Agent","task"):tile("inbox","Jarvis files","folder"))+
      tile("files","Laptop files","folder")+tile("latest","Latest PDF","download")+
      tile("camera",phone?"Camera":"Phone camera","camera")+tile("notices","Notifications","alert")+
      tile("clip","Send clipboard")+tile("chat","Send conversation")+'</div>'+
      row(btn("write","Link or note"),btn("download","Last download"))+
      (phone?row(btn("desktopClip","Get laptop clipboard")):"")+
      (phone?'<p class="fine">Items you send, including clipboard text, are saved in Desktop → Jarvis files.</p>':"")+
      '<h2>Transfers · last hour</h2><div id="history"></div><p class="fine">Use trusted Wi-Fi. History expires in one hour or when Jarvis restarts. Saved copies stay on the laptop.</p>';
    renderBatch();renderDraft();history();
    if(phone&&native)refreshBackgroundCard();
  }
  async function refreshBackgroundCard(){
    const card=$("#background-receive");
    if(!card||!native)return;
    const token=seq;
    try{
      const info=await native.status();
      if(disposed||token!==seq||$("#background-receive")!==card)return;
      $("#background-state").textContent=info.running?"On":"Off";
      $("#background-toggle").textContent=info.running?"Turn off background receiving":"Keep connected";
      $("#background-toggle").classList.toggle("primary",!info.running);
    }catch{
      if($("#background-receive")===card){$("#background-state").textContent="Unavailable";$("#background-toggle").textContent="Open Devices to retry"}
    }
  }
  function present(){
    if(shade.hidden)open();
    else{animate();sync()}
    entrance();
  }
  function entrance(){
    if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    const opt={duration:580,easing:"cubic-bezier(.18,.82,.2,1)"};
    $("#surface").animate([
      {opacity:0,transform:"perspective(1000px) rotateX(8deg) scale(.92)",clipPath:"inset(39% 22% round 54px)"},
      {opacity:1,clipPath:"inset(0% 0% round 28px)",transform:"perspective(1000px) rotateX(-1deg) scale(.996)",offset:.75},
      {opacity:1,transform:"perspective(1000px) rotateX(0) scale(1)",clipPath:"inset(0% round 0px)"}
    ],opt);
    dom.querySelectorAll("#peers,.tools,#drop,.compose,#pane>.entry,.grid button").forEach((node,i)=>{
      node.animate([{opacity:0,transform:"translateY(19px) scale(.975)"},{opacity:1,transform:"none"}],
        {...opt,duration:430,delay:60+Math.min(i,12)*21,fill:"backwards"});
    });
  }
  function open(){
    if(!unlocked())return;
    shade.hidden=false;$("#arrival").hidden=true;
    message();badge();home();sync();
    if(share)showShare();
    if(!options.compact)entrance();
  }
  function close(notify=true){
    air?.leave();
    const wasOpen=!shade.hidden;
    bridges.stop();clearTimeout(agentTimer);thumbnails?.disconnect();
    shade.hidden=true;message();seq++;pane.replaceChildren();share=null;
    doc?.destroy();doc=null;
    if(mediaURL)URL.revokeObjectURL(mediaURL);mediaURL=null;
    cancelAnimationFrame(frameId);
    if(notify && wasOpen && unlocked())options.onClose?.();
  }
  function textScreen(text=""){
    tabScreen("write");
    pane.innerHTML='<h2>Send to '+(phone?"laptop":"phone")+'</h2><textarea id="text" placeholder="Paste links, one per line, or write a note"></textarea>'+
      '<div class="row"><input id="seconds" type="number" min="0" placeholder="Video seconds"><input type="number" id="number" min="1" placeholder="PDF page"></div>'+
      row(btn("link","Send link","primary"),btn("note","Send note"))+row(btn("save","Save in Notes"),btn("remember","Remember"))+
      (air?row(btn("airText","Air Handoff")):"");
    $("#text").value=text;
  }
  function showShare(){
    if(share.error){message(typeof share.error==="string"?share.error:"Choose files or a link, then share to Jarvis again.",true);share=null;return}
    if(share.files?.length){
      tabScreen("share");
      pane.innerHTML='<h2>Share with laptop</h2>'+share.files.map(f=>'<div class="card">'+esc(f.name)+'</div>').join("")+
        row(btn("upload",share.files.length===1?"Send file":"Send "+share.files.length+" files","primary"),air?btn("airShare","Air Handoff"):"",btn("edgeShare","Spatial Drop"));
    }else{
      textScreen(share.text||"");
      const link=(share.text||"").match(/https?:\/\/[^\s]+/);
      if(link)$("#text").value=link[0];
    }
  }
  function receipt(item){
    if(item?.openError)return item.openError;
    return item?.savedAs?"Saved in Desktop → Jarvis files · "+item.savedAs:"Sent to the laptop.";
  }
  async function send(kind,extra={}){
    if(!peerId&&!phone)throw Error("Choose a paired phone under Devices first.");
    const item=await request("send",{peer:peerId,kind,...extra});
    if(!extra.air){share=null;home()}
    message(item.kind==="music"?item.title:item.from==="phone"?receipt(item):phone?(item.open?"Opening on this phone…":"Received from laptop. Select it below."):peer()?.online?"Sending to your phone…":"Queued for up to an hour. Reconnect your phone or open Jarvis.");
    await sync();
  }
  let batch,draft=[];
  async function pickFolder(use){
    try{
      if(native){
        const f=await native.pickFolder({destination:false});
        if(!f.cancelled)use(f);
        return;
      }
      if(window.showDirectoryPicker){
        let dir;
        try{dir=await window.showDirectoryPicker({mode:"read"})}
        catch(e){if(e.name==="AbortError")return}
        if(dir){
          message("Reading folder…");
          use(await window.JarvisFolders.collect([dir]));
          message("Folder ready.");
          return;
        }
      }
      const input=$("#folder-input");
      input.value="";
      input.onchange=()=>{
        try{if(input.files.length)use(window.JarvisFolders.pickerFiles(input.files))}
        catch(e){error(e)}
      };
      input.click();
    }catch(e){error(e)}
  }
  function addFiles(files){
    if(!files.length)return;
    const additions=Array.from(files);
    const next=[...draft,...additions];
    if(next.length>1&&next.some(f=>f.folder))return message("Send the folder on its own, or drop all items together from Explorer.",true);
    if(next.length>35||next.some(f=>!f.folder&&f.size>268435456)||next.reduce((sum,f)=>sum+f.size,0)>=536870912)
      return message("Choose up to 35 files, 256 MB each and under 512 MB together.",true);
    draft=next;
    if(view!=="send")home();else renderDraft();
  }
  function renderDraft(){
    const area=$("#draft");
    if(!area)return;
    area.hidden=!draft.length;
    if(!draft.length){area.replaceChildren();return}
    area.innerHTML='<div class="card"><div class="split"><strong>'+(draft[0].folder?"Folder · "+draft[0].count+(draft[0].count===1?" file":" files"):draft.length+(draft.length===1?" file":" files"))+
      '</strong><small>'+(draft.reduce((total,f)=>total+f.size,0)/1048576).toFixed(2)+' MB</small></div>'+
      '<div class="picks">'+draft.map((file,i)=>'<div><span>'+esc(file.name)+'</span><button data-act="unpick" data-ref="'+i+'" aria-label="Remove '+esc(file.name)+'">×</button></div>').join("")+
      '</div>'+row(btn("shareDraft","Send now","primary"),air?btn("airDraft","Air Handoff"):"",btn("spatial","Spatial Drop"),btn("discardDraft","Clear"))+'</div>';
  }
  function renderBatch(){
    const panel=$("#batch");
    if(!panel||!batch)return;
    panel.hidden=false;
    const {entries,active}=batch;
    const sent=entries.filter(e=>e.sent).length,failed=entries.filter(e=>e.error);
    if(batch.single){
      panel.innerHTML='<div class="card"><strong>'+esc(entries[0].name)+'</strong><p>'+esc(batch.error)+'</p>'+row(btn("retryBatch","Retry file"),btn("dismissBatch","Dismiss"))+'</div>';
      return;
    }
    if(batch.group){
      panel.innerHTML='<div class="card"><strong>'+entries.length+' files · '+(batch.running?"Sending together":batch.error?"Interrupted":phone?"Saved on laptop":"Queued for phone")+'</strong>'+
        '<progress max="100" '+(batch.percent!=null?'value="'+batch.percent+'"':'')+'></progress>'+
        (batch.error?'<p>'+esc(batch.error)+'</p>':'')+
        (!batch.running?row(batch.error?btn("retryBatch","Retry group"):"",btn("dismissBatch","Dismiss")):"")+'</div>';
      return;
    }
    panel.innerHTML='<div class="card"><strong>'+sent+' of '+entries.length+(phone?' saved on laptop':' queued for phone')+'</strong>'+
      '<progress max="'+entries.length+'" value="'+sent+'"></progress>'+
      (active?'<small>'+esc(active.name)+'</small>':'')+
      failed.map(e=>'<p>'+esc(e.name)+' · '+esc(e.error)+'</p>').join("")+
      (!batch.running?row(failed.length?btn("retryBatch","Retry failed"):"",btn("dismissBatch","Dismiss")):"")+'</div>';
  }
  async function uploadOne(file,destination,count,progress,air=false,spatial=false){
    if(file.folder){
      await transferLink();
      if(file.folderKey)return native.uploadFolder({...auth(),folderKey:file.folderKey,air,spatial});
      return uploadBytes(file.blob,destination,"&tree=1"+(spatial?"&spatial=1":air?"&air=1":""),progress);
    }
    if(file.link)return request("send",{peer:destination,kind:"link",text:file.link});
    if(file.size>268435456)throw Error("Over 256 MB. Choose a smaller file.");
    await transferLink();
    if(file.shareKey)return native.upload({...auth(),shareKey:file.shareKey,air,spatial});
    return uploadBytes(file,destination,(spatial?"&spatial=1":air?"&air=1":"")+"&batch="+count+"&name="+encodeURIComponent(file.name),progress);
  }
  function uploadBytes(file,destination,query,progress){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open("POST",endpoint("file?peer="+encodeURIComponent(destination)+query));
      xhr.setRequestHeader("Content-Type","application/octet-stream");
      if(phone)for(const [k,v] of Object.entries(JN.headers()))xhr.setRequestHeader(k,v);
      xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.round(e.loaded/e.total*100))};
      xhr.responseType="json";
      xhr.onload=()=>xhr.status===200?resolve(xhr.response):reject(Error(xhr.response?.error||"Transfer failed. Check the 256 MB limit, Wi-Fi and pairing."));
      xhr.timeout=300000;
      xhr.ontimeout=xhr.onerror=()=>reject(Error("Transfer interrupted. Check Wi-Fi and send again."));
      xhr.send(file);
    });
  }
  async function uploadGroup(job){
    const files=job.entries.map(e=>e.file);
    await transferLink();
    if(files[0].shareKey)return native.uploadGroup({...auth(),keys:files.map(f=>f.shareKey),air:job.air,spatial:job.spatial});
    const header=new TextEncoder().encode(JSON.stringify(files.map(f=>({name:f.name,size:f.size}))));
    const prefix=new DataView(new ArrayBuffer(4));prefix.setUint32(0,header.length);
    const bytes=new Blob([prefix,header,...files]);
    if(files.some(f=>f.size>268435456)||bytes.size>536870912)throw Error("Choose files up to 256 MB each and a group under 512 MB.");
    return uploadBytes(bytes,job.destination,"&bundle=1"+(job.spatial?"&spatial=1":job.air?"&air=1":""),percent=>{
      job.percent=percent;
      if($("#batch progress"))$("#batch progress").value=percent;
      message(percent===100?"Finishing transfer…":"Sending "+files.length+" files · "+percent+"%");
    });
  }
  async function runBatch(){
    if(!batch||batch.running)return;
    const job=batch;
    job.running=true;
    job.error="";job.percent=null;
    if(!shade.hidden&&!job.air)home();
    if(job.group){
      message("Sending "+job.entries.length+" files together…");
      try{
        const result=await uploadGroup(job);
        job.percent=100;
        if(draft.length===job.entries.length&&job.entries.every((e,i)=>draft[i]===e.file)){draft=[];renderDraft()}
        for(const entry of job.entries)entry.file=null;
        message(phone?receipt(result):"Group sent. Check Transfers for delivery.");
      }catch(e){job.error=e.message||"Transfer failed. Check the connection and retry.";message(job.error,true)}
      finally{job.running=false;renderBatch();await sync()}
      return;
    }
    try{
      for(const [i,entry] of job.entries.entries()){
        if(entry.sent)continue;
        if(disposed||!unlocked())break;
        job.active=entry;entry.error="";renderBatch();
        const progress=percent=>message("Sending "+(i+1)+" of "+job.entries.length+(percent!=null?" · "+percent+"%":""));
        progress();
        try{
          const result=await uploadOne(entry.file,job.destination,job.entries.length,progress);
          entry.sent=true;entry.file=null;
          if(result.openError)entry.warning=result.openError;
        }catch(e){entry.error=e.message||"Check your connection and try again."}
      }
    }finally{
      job.active=null;job.running=false;
      for(const e of job.entries)if(!e.sent&&!e.error)e.error="Paused. Unlock and retry.";
      const failed=job.entries.filter(e=>!e.sent).length;
      renderBatch();
      message(failed?failed+" failed. Check the list before retrying.":job.entries.some(e=>e.warning)?"Saved. Check default apps on your laptop.":phone?"Saved in Desktop → Jarvis files.":"Sent. Check Transfers for delivery.",!!failed);
      await sync();
    }
  }
  async function sendFiles(files,air=false,spatial=false){
    if(!files.length)return;
    if(batch?.running)throw Error("Finish the current transfer before sending more files.");
    if(files.length>1&&files.some(f=>f.folder))throw Error("Send this folder on its own.");
    if(files.length>35)throw Error("Choose up to 35 items at a time.");
    if(!phone&&!peerId)throw Error("Choose a phone in Devices.");
    if(files.length===1){
      const file=files[0];
      message("Sending "+file.name+"…");
      const destination=peerId;
      let result;
      try{result=await uploadOne(file,destination,1,n=>message("Sending · "+n+"%"),air,spatial)}
      catch(e){
        batch={single:true,air,spatial,destination,error:e.message,entries:[{name:file.name,file}]};
        if(!shade.hidden)home();
        throw e;
      }
      if(batch?.single)batch=null;
      if(draft.length===1&&draft[0]===file){draft=[];renderDraft()}
      if(!air){share=null;home()}
      message(phone?receipt(result):peer()?.online?"Sending to your phone…":"Queued for up to an hour. Reconnect your phone or open Jarvis.");
      return sync();
    }
    share=null;
    batch={air,spatial,destination:peerId,group:!files[0].link,entries:files.map(file=>({file,name:file.name}))};
    await runBatch();
  }
  function sendFile(file){return sendFiles(file?[file]:[])}
  async function library(){
    const token=tabScreen("library");
    const d=await action("library");
    if(seq!==token)return;
    const section=(title,list,format)=>"<h2>"+title+"</h2>"+(!list?"<p>Unavailable. Check Jarvis and retry.</p>":list.map(format).join("")||"<p>Nothing here yet.</p>");
    pane.innerHTML=row(btn("write","New note or memory"),btn("library","Refresh"))+
      section("Open tasks",d.tasks,t=>entry("task","task",t.title,"Send task · "+(t.priority||"normal"),t.id))+
      section("Jarvis missions",d.jobs?.slice(0,12),j=>entry("job","task",j.goal,"Send progress · "+j.status,j.id))+
      section("Notes",d.notes,n=>entry("savedNote","note",n.filename,"Send note",n.filename))+
      section("Shared memory",d.memories,m=>entry("memoryNote","note",m.content,"Share as note",m.content));
  }
  let player;
  async function media(){
    const token=tabScreen("media");
    const d=await action("player");
    if(seq!==token)return;
    player=d;
    const seconds=Math.floor(d.seconds||0);
    pane.innerHTML='<div class="card">'+icon("music")+'<h2>Now playing</h2><strong>'+esc(d.title||"No track detected")+'</strong><p>'+esc(d.artist||"")+
      (seconds?" · "+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0"):"")+'</p></div><h2>Laptop audio</h2>'+
      row(btn("prev","Previous"),btn("play-pause","Play / pause"),btn("next","Next"))+
      '<h2>Spotify Connect</h2>'+(d.devices.length?
        d.devices.map(x=>entry("spotify",x.type==="Computer"?"desktop":"phone",x.name,x.active?"Playing here":"Move playback here",x.id)).join("")+
        row(btn("sp-prev","Back"),btn("sp-play-pause",d.playing?"Pause":"Play"),btn("sp-next","Next")):
        '<p>Open Spotify on both devices and sign in to Spotify Premium in Jarvis, then refresh.</p>')+
      row(btn("media","Refresh playback"));
  }
  async function devices(){
    const token=tabScreen("prefs");
    const info=await native?.status();
    if(token!==seq)return;
    const p=peer();
    pane.innerHTML='<h2>Paired devices</h2>'+data.devices.map(d=>entry("choose","phone",d.name,(d.id===peerId?"Selected · ":"")+(d.online?"Connected":"Offline"),d.id)).join("")+
      (!data.devices.length?"<p>Pair a phone in Phone Remote on the laptop.</p>":"")+
      (native?'<h2>Background receiving</h2><p>'+(info.running?"On · ":"")+"Receive even after closing Jarvis. Files save to Downloads → Jarvis. Keep the notification active. Transfers can use mobile data over Tailscale."+'</p>'+
        row(btn(info.running?"disconnect":"connect",info.running?"Disconnect":"Keep connected","primary"),btn("widget","Add widget")):"")+
      (native?row(btn("network","Network & Wake-on-LAN")):"")+
      (p?'<h2>Alerts</h2>'+row(btn(p.alerts?"alertsOff":"alertsOn",p.alerts?"Stop laptop alerts":"Receive Jarvis alerts"))+
        '<p>Includes Jarvis activity and research notifications. Alerts are private until you unlock Jarvis.</p>':"")+
      (p&&!phone?'<h2>Proximity · Wi-Fi</h2><p>Runs while Jarvis is running. Enable Keep connected on your phone. Loss of contact for 90 seconds counts as leaving, including a Wi-Fi outage.</p>'+
        '<label>When this phone connects<select id="arrive"><option value="">Do nothing</option><option value="notify">Welcome alert</option><option value="spotify">Open Spotify</option><option value="chrome">Open Chrome</option><option value="notepad">Open Notepad</option></select></label>'+
        '<label>When this phone leaves<select id="leave"><option value="">Do nothing</option><option value="notify">Log departure</option><option value="mute">Mute laptop</option></select></label>'+
        row(btn("rules","Apply for this session","primary")):"")+
        '<p class="fine">Active now means recent Jarvis interaction. Network presence is approximate. No background clipboard access.</p>';
    if($("#arrive")){$("#arrive").value=p.arrive;$("#leave").value=p.leave}
  }
  async function openLink(url){
    if(!/^https?:\/\//i.test(url))throw Error("Use a web link.");
    if(native)await native.openLink({url});
    else window.open(url,"_blank","noopener,noreferrer");
  }
  async function inbox(id){
    if(!native || !unlocked())return;
    open();
    const token=tabScreen("detail");
    try {
      const item=await native.received({id});
      if(seq!==token||!unlocked())return;
      current=item;
      const body=item.kind==="folder"?"Saved in your chosen folder · "+(item.savedAs||item.title):item.batch?"Saved in Downloads → Jarvis\n"+item.batch.map(f=>f.name).join("\n"):item.kind==="file"?"Saved in Downloads → Jarvis":item.kind==="chat"?
        item.messages.map(m=>m.content).join("\n\n"):item.text||"";
      pane.innerHTML='<h2>'+esc(item.title)+'</h2><div class="copy">'+esc(body)+'</div>'+
        row(item.kind==="link"?btn("visit","Open link","primary"):"",item.text?btn("copy","Copy"):"",btn("send","Handoff"));
      if(item.kind==="link")await openLink(item.text);
    }catch(e){if(seq===token)error(e)}
  }
  const folderSaves=new Map();
  function saveFolder(id){
    if(!folderSaves.has(id)){
      const work=(async()=>{
        try{
          await transferLink();
          const result=await native.downloadFolder({...auth(),id});
          return result.savedAs;
        }catch(e){folderSaves.delete(id);throw e}
      })();
      folderSaves.set(id,work);
    }
    return folderSaves.get(id);
  }
  async function read(id,auto=false){
    const item=data.items.find(x=>x.id===id);
    if(!item)throw Error("This transfer expired. Send it again.");
    const token=tabScreen("detail");
    current=["file","batch","folder"].includes(item.kind)?item:await request("data?id="+id);
    if(seq!==token)return;
    let actions="",body=esc(current.text);
    switch(current.kind){
      case "folder":{
        body=item.files+(item.files===1?" file":" files")+" · "+(item.dirs-1)+" subfolders · "+(item.size/1048576).toFixed(2)+" MB";
        if(native&&item.from==="desktop"){
          const {folderReady}=await native.status();
          if(seq!==token)return;
          let saved=item.received?item.title:"";
          if(!saved&&(folderSaves.has(id)||auto&&folderReady)){
            pane.innerHTML="<h2>Saving "+esc(item.title)+"…</h2>";
            try{saved=await saveFolder(id)}catch(e){error(e)}
            if(seq!==token)return;
          }
          if(saved)body+="<br>Saved in your chosen folder · "+esc(saved);
          else{
            body+=folderReady?"":"<br>Choose a folder such as Downloads / Jarvis. Future folders will save there automatically.";
            actions=row(folderReady?btn("saveFolder","Save folder","primary"):"",btn("folderLocation",folderReady?"Change location":"Choose save location","primary"));
          }
        }else if(!native)actions=row(btn("get","Download ZIP","primary"));
        break;
      }
      case "batch":{
        const receivedHere=phone&&native&&item.from==="desktop";
        let saved=item.received;
        if(receivedHere&&groupDownloads.has(id)){
          pane.innerHTML="<h2>Saving "+item.batch.length+" files…</h2>";
          saved=await groupDownloads.get(id);
          if(token!==seq)return;
        }
        body=(receivedHere&&saved?"Saved in Downloads → Jarvis<br>":"")+item.batch.map((f,i)=>
          phone&&native?'<p>'+esc(f.savedAs||f.name)+'</p>':entry("savePart","file",f.savedAs||f.name,"Download · "+(f.size/1048576).toFixed(2)+" MB",i)).join("");
        if(receivedHere&&!saved)actions=row(btn("saveGroup","Save all to Downloads","primary"));
        break;
      }
      case "link":actions=row(btn("visit","Open link","primary"),btn("copy","Copy"));break;
      case "file":
        body=(current.size/1048576).toFixed(2)+" MB";
        actions=row(btn("get","Save to Downloads","primary"),/\.pdf$/i.test(current.title)?btn("pdf","Read · p. "+current.page):"");
        break;
      case "chat":
        body=current.messages.map(m=>'<small>'+esc(m.role==="user"?"You":"Jarvis")+'</small>'+esc(m.content)).join("<br><br>");
        if(current.from!==(phone?"phone":"desktop"))actions=row(btn("restore","Continue conversation","primary"));
        break;
      case "task": {
        const list=await action("library");
        if(seq!==token)return;
        const task=list.tasks?.find(t=>t.id===current.ref);
        body=esc(task?.description||"")+(task?"<p>Open · "+esc(task.priority)+"</p>":"<p>Completed or unavailable</p>");
        if(task)actions=row(btn("finish","Mark complete","primary"));break;
      }
      case "job":{
        const j=await action("job",{ref:current.ref});
        if(seq!==token)return;
        body=esc(j.status)+"<br>"+j.steps.map(x=>esc(x.name)+" · "+esc(x.status)).join("<br>");
        actions=row(btn("refreshJob","Refresh progress"));
        if(j.status==="paused_checkpoint") actions+='<p>'+esc(j.question||"Review the checkpoint on your laptop before answering.")+'</p><input id="answer" placeholder="Checkpoint answer">'+row(btn("resume","Resume mission"));
        break;
      }
      case "clip":actions=row(btn("copy","Copy on this device","primary"),phone?btn("insertPhone","Insert on phone cursor"):"");break;
      case "note":actions=row(btn("edit","Edit note"),btn("copy","Copy"),btn("save","Save in Notes"));break;
    }
    const saved=current.savedAs?'<p>Saved in Desktop → Jarvis files · '+esc(current.savedAs)+'</p>'+(phone?"":row(btn("inbox","Open Jarvis files"))):"";
    pane.innerHTML='<h2>'+esc(current.kind)+'</h2><div class="card"><strong>'+esc(current.title)+'</strong><div class="copy">'+body+'</div></div>'+saved+actions+row(btn("erase","Remove from history"));
  }
  async function pdf(){
    if(current.size>67108864)throw Error("Use Save to Downloads for PDFs larger than 64 MB.");
    const token=tabScreen("pdf");
    const pdfjs=await import(assets+"pdf.js");
    pdfjs.GlobalWorkerOptions.workerSrc=assets+"pdf.worker.js";
    const response=await fileBytes(current.id);
    const pdf=await pdfjs.getDocument({data:await response.arrayBuffer(),isEvalSupported:false}).promise;
    if(seq!==token){pdf.destroy();return}
    doc?.destroy();doc=pdf;reader=Math.min(current.page,pdf.numPages);
    pane.innerHTML='<h2>'+esc(current.title)+'</h2>'+row(btn("previousPage","Previous"),'<input type="number" aria-label="Page" id="pageNo" min="1" max="'+pdf.numPages+'">',btn("nextPage","Next"))+
      '<small id="count"></small><canvas id="page"></canvas>'+row(btn("return","Send this page","primary"),btn("get","Save PDF"));
    $("#pageNo").onchange=()=>paintPage(Number($("#pageNo").value)).catch(error);
    await paintPage(reader);
  }
  let renderTask;
  async function paintPage(num){
    reader=Math.max(1,Math.min(doc.numPages,Math.round(num)||1));$("#pageNo").value=reader;
    $("#count").textContent="Page "+reader+" of "+doc.numPages;
    renderTask?.cancel();
    const p=await doc.getPage(reader), canvas=$("#page");
    if(!canvas || p.pageNumber!==reader)return;
    const box=p.getViewport({scale:1});
    const viewport=p.getViewport({scale:Math.min(2,1600/Math.max(box.width,box.height))});
    canvas.width=viewport.width;canvas.height=viewport.height;
    renderTask=p.render({canvas,canvasContext:canvas.getContext("2d"),viewport});
    await renderTask.promise.catch(e=>{if(e.name!=="RenderingCancelledException")throw e});
  }
  let folder=[],filter="",pageOffset=0,mediaURL,category="",order="name",thumbnails;
  async function explorer(parts=[],query="",offset=0,kind=category) {
    if(!unlocked())return;
    folder=parts;filter=query;pageOffset=offset;
    const token=tabScreen("files");
    category=kind||"";
    const d=await action("files",{parts,query,offset,kind:category,sort:order});
    if(seq!==token)return;
    pane.innerHTML='<div class="split"><h2>Laptop files</h2>'+btn("latest","Latest PDF","primary")+'</div>'+
      '<p>Read only · '+esc(parts.join(" / ")||"All libraries")+'</p>'+
      '<form class="row" id="search"><input type="search" id="find" style="flex:3" placeholder="Search here…" value="'+esc(query)+'"><button>Search</button></form>'+
      '<div class="filters"><select id="kind" aria-label="File type"><option value="">All types</option><option value="pdf">PDFs</option><option value="docs">Documents</option><option value="photo">Photos</option><option value="video">Videos</option><option value="content">Inside PDF & text</option></select><select aria-label="Sort" id="order"><option value="name">By name</option><option value="newest">Newest</option><option value="size">Largest</option></select></div>'+
      (category==="content"?"<p>Searches up to 80 documents per page, first 25 PDF pages. Narrow the folder for faster results.</p>":"")+
      (parts.length||query||category?row(btn("up",query?"Clear search":"Up one folder"),btn("files","All folders")):"")+
      (parts.length&&!query&&!category?row(btn("getFolder",phone?"Get this folder":"Send this folder")):"")+
      (d.entries.map((f,i)=>entry("browse",f.dir?"folder":"file",f.name,
        (f.dir?"Folder":(f.size/1048576).toFixed(2)+" MB")+(query?" · "+f.parts.slice(0,-1).join(" / "):f.at?" · "+new Date(f.at).toLocaleDateString():""),i)).join("")||
        "<p>No matching files. Try a shorter name or search from All folders.</p>")+
      row(offset?btn("prevFiles","Previous"):"",d.more?btn("nextFiles","Next"):"")+
      (d.limited?"<p>Partial results. Search inside a specific folder to narrow the list.</p>":"");
    $("#search").onsubmit=e=>{e.preventDefault();perform("search")};
    $("#kind").value=category;$("#order").value=order;
    $("#kind").onchange=$("#order").onchange=()=>{category=$("#kind").value;order=$("#order").value;perform("search")};
    thumbnails?.disconnect();
    thumbnails=new IntersectionObserver(entries=>entries.forEach(async e=>{
      if(!e.isIntersecting||seq!==token)return;
      thumbnails.unobserve(e.target);
      try{
        const img=new Image();img.alt="";img.src=(await action("thumbnail",{parts:e.target.file.parts})).image;
        if(seq===token)e.target.firstElementChild.replaceWith(img);
      }catch{}
    }));
    pane.querySelectorAll('[data-act="browse"]').forEach(el=>{
      const f=el.file=d.entries[Number(el.dataset.ref)];
      if(!f.dir&&/\.(?:jpe?g|png|webp)$/i.test(f.name))thumbnails.observe(el);
    });
  }
  async function receiveFile(item,auto=false) {
    if(!unlocked())return;
    if(auto&&native&&item.batchSize>1){
      await JN.checkLink?.();
      await native.download({...auth(),name:item.title,id:item.id,batch:true});
      if(!unlocked())return;
      if(item.size>67108864||!/\.(pdf|png|jpe?g|webp|gif|mp3|wav|mp4|webm|txt|csv)$/i.test(item.title)){
        if(shade.hidden)open();
        return message("Saved in Downloads → Jarvis · "+item.title);
      }
    }
    if(shade.hidden)open();
    await read(item.id);
    message();
    if(!current || current.id!==item.id || shade.hidden)return;
    const external=/\.(?:docx|pptx|xlsx|heic|m4a|mov|mkv)$/i.test(item.title)||
      item.size>67108864&&/\.(?:pdf|mp4|webm|mp3|wav|png|jpe?g)$/i.test(item.title);
    const saveInJarvis=!!(item.air||item.spatial);
    if(auto&&native&&(external||saveInJarvis)){
      message(saveInJarvis?"Saving in Downloads → Jarvis…":"Saving in Downloads and opening…");
      await transferLink();
      const saved=await native.download({...auth(),name:item.title,id:item.id,batch:saveInJarvis,open:external});
      if(!unlocked()||current?.id!==item.id||shade.hidden)return;
      message(saveInJarvis?"Saved in Downloads → Jarvis":"Saved in Downloads.");
      if(external)return;
      // Prefer the new local copy for the inline preview. Fall back to the
      // broker when the Android WebView cannot read a MediaStore URI.
      if(saved?.uri&&window.Capacitor?.convertFileSrc&&item.size<=67108864&&
         /\.(pdf|png|jpg|jpeg|webp|gif|mp3|wav|mp4|webm|txt|csv)$/i.test(item.title)){
        ahead.set(item.id,fetch(window.Capacitor.convertFileSrc(saved.uri))
          .then(r=>r.ok?r.blob():null).then(b=>b?.size===item.size?b:null).catch(()=>null));
        setTimeout(()=>ahead.delete(item.id),15000);
      }
    }
    if(/\.pdf$/i.test(item.title)){
      try{await pdf()}catch(e){
        await read(item.id);
        message("Preview unavailable. This PDF may be encrypted or too large. Save it to Downloads to open in a reader.",true);
      }
    }else if(item.size<=67108864 && /\.(png|jpg|jpeg|webp|gif|mp3|wav|mp4|webm|txt|csv)$/i.test(item.title)){
      const response=await fileBytes(item.id);
      if(view!=="detail"||current.id!==item.id)return;
      if(/\.(txt|csv)$/i.test(item.title)){
        const text=document.createElement("pre");text.className="copy";text.textContent=(await response.text()).slice(0,64000);
        pane.append(text);return;
      }
      const ext=item.title.split(".").pop().toLowerCase();
      const tag=/mp4|webm/.test(ext)?"video":/mp3|wav/.test(ext)?"audio":"img";
      const file=document.createElement(tag);
      const mime=(tag==="img"?"image":tag)+"/"+({jpg:"jpeg",mp3:"mpeg"}[ext]||ext);
      if(mediaURL)URL.revokeObjectURL(mediaURL);
      mediaURL=URL.createObjectURL(new Blob([await response.blob()],{type:mime}));
      file.style.cssText="width:100%;max-height:52vh;object-fit:contain";file.controls=true;file.src=mediaURL;
      pane.append(file);
      if(tag!=="img"&&auto)file.play().catch(()=>message("Tap Play to start playback."));
    }
  }
  async function openFile(parts,page,air=false){
    if(!unlocked())return;
    message("Getting file from laptop…");
    await action("openFile",{parts,page,air});
    message(phone?"Opening on your phone…":peer()?.online?"Opening on the phone…":"Queued. Open Jarvis on your phone.");await sync();
  }
  let mission,agentTimer;
  function planView(plan){
    if(!unlocked()||shade.hidden)return;
    mission=plan.id;clearTimeout(agentTimer);
    const token=tabScreen("agent");
    const waiting=plan.status==="awaiting_approval",running=plan.status==="running";
    pane.innerHTML='<h2>Computer Agent · '+esc(plan.status.replaceAll("_"," "))+'</h2><strong>'+esc(plan.goal)+'</strong>'+
      plan.steps.map((s,i)=>'<div class="card"><small>'+String(i+1).padStart(2,"0")+' · '+esc(s.status)+'</small>'+esc(s.title)+
        (s.detail?'<p>'+esc(s.detail)+'</p>':"")+'</div>').join("")+
      (plan.error?'<p>'+esc(plan.error)+'</p>':"")+
      (waiting?'<p>Review all apps, actions and destinations. Approval runs these steps on your laptop.</p>'+row(btn("approvePlan","Approve and run","primary"),btn("cancelPlan","Cancel")):
       plan.status==="paused_checkpoint"?'<p>'+esc(plan.question||"Check the laptop before continuing.")+'</p><input id="answer" placeholder="Your answer">'+row(btn("answerPlan","Continue"),btn("cancelPlan","Cancel")):
       running?row(btn("cancelPlan","Stop mission")):row(btn("agent","New plan")));
    if(running)agentTimer=setTimeout(async()=>{
      if(token!==seq)return;
      try{const next=await action("status",{id:mission});if(token===seq)planView(next)}catch(e){if(token===seq)error(e)}
    },2200);
  }
  async function reviewPlan(name,extra={}){
    clearTimeout(agentTimer);
    const token=seq;
    const result=await action(name,{id:mission,...extra});
    if(token===seq)planView(result);
  }
  let stack=[],routing=false;
  function spatial(files=draft){
    tabScreen("spatial");
    stack=files.slice();
    const right=data.side!=="left",off=data.side==="off";
    const direction=(phone?right:!right)?"left":"right";
    const name=stack.length===1?stack[0].name:stack.length?stack.length+" files":"Choose files";
    pane.innerHTML='<h2>Spatial Drop</h2><p>Where is your phone?</p>'+
      '<div id="sides">'+["left","right","off"].map(v=>'<button data-act="spatialSide" data-ref="'+v+'" aria-pressed="'+(v===(data.side||"right"))+'">'+v+'</button>').join("")+'</div>'+
      (off?'<p>Edge sharing is off. Choose a side to turn it on.</p>':
      '<div id="portal" class="'+direction+'"><i></i><button id="parcel" aria-label="'+esc(name)+'">'+icon(stack.length?"folder":"file")+'<span>'+esc(name)+'</span></button></div>'+
      '<p id="edge-tip">'+(stack.length?"Slide the stack to the "+direction+" edge and release to send.":phone?"Choose a file here, or use Share → Jarvis in another app.":"Drag files or folders from Explorer to the "+(right?"right":"left")+" edge of your main display. Release over the phone name. Keep only one paired phone online.")+'</p>'+
      row(stack[0]?.shareKey||stack[0]?.folder?"":btn("edgePick",stack.length?"Add files":"Choose files"),stack.length?btn("edgeSend","Send now","primary"):btn("edgeFolder","Choose folder"))+
      '<input hidden multiple type="file" id="edge-files">');
    if(off)return;
    $("#edge-files").onchange=e=>{const more=[...e.target.files];if(stack.length+more.length>35)return message("Choose up to 35 files.",true);spatial(stack.concat(more))};
    const parcel=$("#parcel"),portal=$("#portal");
    let start=null,armed=false;
    parcel.onpointerdown=e=>{
      if(!stack.length||routing||!e.isPrimary)return;
      e.preventDefault();start=e.clientX;parcel.setPointerCapture(e.pointerId);
    };
    parcel.onclick=()=>{if(!stack.length)$("#edge-files").click()};
    parcel.onpointermove=e=>{
      if(start===null||!parcel.hasPointerCapture(e.pointerId))return;
      const sign=direction==="left"?-1:1,range=portal.clientWidth*.37;
      const delta=Math.max(0,Math.min(range,sign*(e.clientX-start)));
      parcel.style.transform="translateX("+sign*delta+"px) rotate("+sign*delta/range*9+"deg) scale("+(1-delta/range*.25)+")";
      const hot=delta>=range*.77;
      if(hot!==armed){armed=hot;portal.classList.toggle("armed",hot);if(hot)JN?.vibrate?.(12)}
    };
    parcel.onpointerup=parcel.onpointercancel=e=>{
      if(start===null||!e.isPrimary)return;
      start=null;parcel.style.transform="";portal.classList.remove("armed");
      if(armed&&e.type==="pointerup")perform("edgeSend");
      armed=false;
    };
  }
  function keyboardScreen(){
    tabScreen("keyboard");
    pane.innerHTML='<h2>Universal Keyboard</h2>'+(phone?
      '<div class="card"><strong>Use your laptop keyboard</strong><p>Enable Jarvis Keyboard in Android settings once. Select it in the keyboard picker, tap a text field and press Connect.</p>'+
      (native?row(btn("enableKeys","Settings"),btn("chooseKeys","Pick keyboard","primary")):"<p>Install the Jarvis Android app to use this feature.</p>")+
      '</div><p>On your laptop press Alt + Shift + J, open Universal Keyboard and click the typing area. Each new field needs a fresh connection.</p>':
      '<div class="card"><strong id="key-state">Waiting for your phone</strong><p>On your phone, select Jarvis Keyboard in a text field and tap Connect.</p>'+
      '<textarea id="typing" rows="2" placeholder="Click here to type on your phone" aria-label="Type on phone" autocomplete="off" spellcheck="false" disabled></textarea></div>'+
      '<p>Only this box sends keystrokes. Escape stops typing. Use the phone to submit or enter passwords.</p>');
    if(phone)return;
    const box=$("#typing");
    let queue=Promise.resolve(),generation=0;
    box.onblur=()=>{generation++;box.value=""};
    const emit=(key,text="")=>{
      const session=box.dataset.session,at=performance.now(),n=generation;
      if(!session||dom.activeElement!==box||document.hidden)return;
      queue=queue.then(async()=>{
        if(n!==generation||session!==box.dataset.session||dom.activeElement!==box||document.hidden)return;
        if(performance.now()-at>600)throw Error("Connection slowed down. Click to resume typing.");
        await action("keyboardType",{session,key,text});
      }).catch(e=>{box.blur();error(e)});
    };
    box.onkeydown=e=>{
      if(e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return;
      const key={Backspace:"back",Delete:"delete",Enter:"line",ArrowLeft:"left",ArrowRight:"right"}[e.key];
      if(key){e.preventDefault();emit(key)}
    };
    box.oninput=e=>{if(!e.isComposing&&box.value){emit("text",box.value);box.value=""}};
    box.onfocus=()=>message();
    keyboardState();
  }
  function keyboardState(){
    const box=$("#typing");
    if(!box)return;
    const session=peer()?.keyboard||"";
    if(session!==box.dataset.session){box.blur();box.value="";box.dataset.session=session;box.disabled=!session}
    $("#key-state").textContent=session?"Ready · "+peer().name:"Waiting for your phone";
  }
  async function click(act,ref){
    if(act==="keyboard")return keyboardScreen();
    if(act==="enableKeys"||act==="chooseKeys"){await transferLink();return native.keyboard({...auth(),settings:act==="enableKeys"})}
    if(act==="spatial")return spatial();
    if(act==="edgeShare")return spatial(share.files);
    if(act==="spatialSide"){const next=await action("spatialSide",{side:ref});data.side=next.side;if(view==="spatial")spatial(stack);return}
    if(act==="edgeFolder")return pickFolder(f=>spatial([f]));
    if(act==="addFolder"){
      if(draft.length)return message("Send or clear your current selection before adding a folder.",true);
      return pickFolder(f=>addFiles([f]));
    }
    if(act==="getFolder"){
      message("Preparing folder…");
      await action("openFolder",{parts:folder});
      home();message(phone?"Receiving folder…":"Folder sent to Handoff.");
      return sync();
    }
    if(act==="saveFolder"||act==="folderLocation"){
      const id=current.id;
      if(act==="folderLocation"&&(await native.pickFolder({destination:true})).cancelled)return;
      message("Saving folder…");
      const token=seq;
      const name=await saveFolder(id);
      if(token===seq)await read(id);
      message("Saved · "+name);return;
    }
    if(act==="edgePick")return $("#edge-files").click();
    if(act==="edgeSend"){
      if(routing||!stack.length)return;
      routing=true;
      try{await sendFiles(stack.slice(),false,true)}finally{routing=false}
      return;
    }
    if(act==="liveItem")return air.show({context:true});
    if(act==="addFiles")return $("#more-files").click();
    if(act==="unpick"){draft.splice(Number(ref),1);return renderDraft()}
    if(act==="discardDraft"){draft=[];return renderDraft()}
    if(act==="airDraft")return air.show({files:draft.slice()});
    if(act==="shareDraft"){
      const files=draft;
      await sendFiles(files);
      if(!batch?.error&&draft===files){draft=[];renderDraft()}
      return;
    }
    if(act==="airText"){
      let text=$("#text").value.trim();
      if(!text)return message("Enter a link or note first.",true);
      if(/^https?:\/\/\S+$/i.test(text)){
        const url=new URL(text),seconds=Number($("#seconds").value),page=Number($("#number").value);
        if(seconds>0&&/(^|\.)(youtube\.com|youtu\.be)$/i.test(url.hostname)){
          url.searchParams.delete("start");url.searchParams.set("t",Math.floor(seconds)+"s");
        }
        if(page>=1&&/\.pdf$/i.test(url.pathname))url.hash="page="+Math.floor(page);
        text=url.href;
      }
      return air.show({text});
    }
    if(act==="air"||act==="airShare")return air.show(act==="airShare"?share:null);
    if(await bridges.click(act,ref))return;
    if(act==="agent"){
      tabScreen("agent");
      pane.innerHTML='<h2>Computer Agent</h2><textarea id="goal" maxlength="600" placeholder="Open Calculator, then open Notepad"></textarea><p>Simple steps run locally. Other goals use your configured Jarvis planner. Review before running.</p>'+
        row(btn("plan","Build plan","primary"),mission?btn("status","Last plan"):"");return;
    }
    if(act==="plan")return reviewPlan(act,{goal:$("#goal").value.trim()});
    if(["status","approvePlan","answerPlan","cancelPlan"].includes(act))return reviewPlan(act,{text:$("#answer")?.value});
    if(act==="context")return send("context");
    if(act==="inbox")return action("inbox");
    if(act==="files")return explorer([],"",0,"");
    if(act==="latest")return send("pdf");
    if(act==="search")return explorer(folder,$("#find").value.trim());
    if(act==="up")return explorer(filter?folder:folder.slice(0,-1));
    if(act==="nextFiles"||act==="prevFiles")return explorer(folder,filter,pageOffset+(act==="nextFiles"?80:-80));
    if(act==="browse"){
      const f=pane.querySelector('[data-act="browse"][data-ref="'+ref+'"]').file;
      return f.dir?explorer(f.parts):openFile(f.parts,f.page);
    }
    if(act==="back" && view==="files")return filter?explorer(folder):folder.length?explorer(folder.slice(0,-1)):home();
    if(act==="back" && (view==="pdf"||view==="detail") && (folder.length||filter))return explorer(folder,filter,pageOffset);
    const value=()=>$("#text")?.value??current?.text;
    if(act==="close")return close();
    if(act==="back"||act==="send")return home();
    if(act==="open")return open();
    if(act==="arrival"){open();return read(arriving)}
    if(act==="library")return library();
    if(act==="prefs")return devices();
    if(act==="choose"){peerId=ref;chosen=true;badge();return devices()}
    if(act==="rules"){
      await request("presence",{peer:peerId,arrive:$("#arrive").value,leave:$("#leave").value});
      message("Proximity rules applied for this session.");return;
    }
    if(act==="alertsOn"||act==="alertsOff"){
      const enabled=act==="alertsOn";await action("alerts",{enabled});peer().alerts=enabled;return devices();
    }
    if(act==="connect"||act==="disconnect"){
      await native.link({...auth(),enabled:act==="connect"});
      await new Promise(resolve=>setTimeout(resolve,350));return devices();
    }
    if(act==="background"){
      const info=await native.status();
      const enabled=!info.running;
      await native.link({...auth(),enabled});
      await refreshBackgroundCard();
      message(enabled?"Background receiving is on.":"Background receiving is off.");
      return;
    }
    if(act==="widget"){
      const d=await window.Capacitor.Plugins.JarvisNative.pinWidget({type:"handoff"});
      if(!d.ok)throw Error("Long press the home screen, choose Widgets and search Jarvis.");
      return;
    }
    if(act==="media")return media();
    if(["prev","play-pause","next","sp-prev","sp-next","sp-play-pause"].includes(act)){
      await action("media",{key:act.replace("sp-",""),spotify:act.startsWith("sp-"),pause:player.playing});
      message("Playback command sent.");return media();
    }
    if(act==="spotify")return send("spotify",{deviceId:ref});
    if(act==="write")return textScreen();
    if(act==="edit")return textScreen(current.text);
    if(act==="upload"){
      return sendFiles(share.files);
    }
    if(act==="retryBatch"){
      if(!phone&&batch.destination!==peerId)throw Error("Select the original phone in Devices before retrying.");
      if(batch.single)return sendFiles([batch.entries[0].file],batch.air,batch.spatial);
      return runBatch();
    }
    if(act==="dismissBatch"&&!batch?.running){batch=null;return home()}
    if(act==="file")return $("#file").click();
    if(act==="tab"||act==="download"||act==="desktopClip")return send(act);
    if(act==="link"){
      const lines=value().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if(lines.length>1){
        if(lines.some(x=>!/^https?:\/\/\S+$/i.test(x)))throw Error("Use one web link per line, or send this as a note.");
        return sendFiles(lines.map(link=>({name:link,link})));
      }
      return send("link",{text:value(),seconds:Number($("#seconds").value),page:Number($("#number").value)});
    }
    if(act==="note"||act==="memoryNote")return send("note",{text:ref||value()});
    if(act==="save"||act==="remember"){
      await action(act==="save"?"note":"memory",{text:value()});message(act==="save"?"Saved in Notes.":"Saved to Jarvis memory.");return;
    }
    if(act==="clip"){
      const text=native?(await native.clipboard()).text:await navigator.clipboard.readText();
      if(text?.length>48000)throw Error("Clipboard is too long. Send it as a text file.");
      return send("clip",{text});
    }
    if(act==="chat")return send("chat",{messages:await conversation()});
    if(["task","job","savedNote"].includes(act))return send(act,{ref});
    if(act==="read"){const item=data.items.find(x=>x.id===ref);return item?.kind==="file"?receiveFile(item):read(ref)}
    if(act==="saveGroup"){const item=current;if(await saveGroup(item))await read(item.id);return}
    if(act==="savePart"){
      const a=document.createElement("a");a.download=current.batch[Number(ref)].name;
      a.href=endpoint("data?id="+current.id+"&index="+Number(ref));a.click();return;
    }
    if(act==="refreshJob")return read(current.id);
    if(act==="resume"){
      if(!$("#answer").value.trim())throw Error("Type an answer first.");
      await action("resume",{ref:current.ref,id:current.id,text:$("#answer").value});return read(current.id);
    }
    if(act==="finish"){await action("finish",{ref:current.ref});message("Task updated on both devices.");return read(current.id)}
    if(act==="copy"){
      if(native)await native.clipboard({text:current.text});else await navigator.clipboard.writeText(current.text);
      message("Copied. Paste in any app.");return;
    }
    if(act==="insertPhone"){
      // Types the laptop clipboard at the cursor of the phone's Jarvis keyboard.
      await action("keyboardInsert");
      message("Typed at the cursor of the Jarvis keyboard on your phone.");return;
    }
    if(act==="restore"){await restore(current);return close()}
    if(act==="visit")return openLink(current.text);
    if(act==="erase"){await request("erase",{id:current.id});data.items=data.items.filter(x=>x.id!==current.id);return home()}
    if(act==="pdf")return pdf();
    if(act==="nextPage"||act==="previousPage")return paintPage(reader+(act==="nextPage"?1:-1));
    if(act==="return")return send("return",{ref:current.id,page:reader});
    if(act==="get"){
      if(native){message("Saving…");await JN.checkLink?.();await native.download({...auth(),name:current.title,id:current.id});message("Saved in Downloads.");}
      else {
        const a=document.createElement("a");a.download=current.title+(current.kind==="folder"?".zip":"");
        a.href=endpoint("data?id="+current.id);a.click();
      }
    }
  }
  async function perform(act,ref){
    if(!unlocked())return;
    if(act==="close")return close();
    if(actionBusy)return;
    actionBusy=true;message();
    const timer=setTimeout(()=>{if(!$("#status").textContent)message("Working…")},550);
    try{await click(act,ref)}
    catch(e){error(e)}
    finally{clearTimeout(timer);if($("#status").textContent==="Working…")message();actionBusy=false}
  }
  dom.addEventListener("click",e=>{
    const b=e.target.closest("[data-act]");
    if(b){if(phone)JN.vibrate(9);perform(b.dataset.act,b.dataset.ref)}
    if(e.target===shade)close();
  });
  $("#more-files").onchange=e=>{addFiles(e.target.files);e.target.value=""};
  if(!phone)window.addEventListener("paste",e=>{
    if(shade.hidden||!unlocked()||view!=="send"||!e.clipboardData?.files.length)return;
    e.preventDefault();addFiles(e.clipboardData.files);
  },{signal});
  $("#file").onchange=e=>{sendFiles(Array.from(e.target.files)).catch(error);e.target.value=""};
  shade.ondragover=e=>{e.preventDefault();$("#drop")?.classList.add("over")};
  shade.ondragleave=()=>$("#drop")?.classList.remove("over");
  shade.ondrop=async e=>{
    e.preventDefault();$("#drop")?.classList.remove("over");
    const shift=e.shiftKey;
    try{
      const files=await window.JarvisFolders.drop(e.dataTransfer);
      if(!air?.drop(files)){
        if(view==="spatial")spatial(files);
        else if(draft.length||shift)addFiles(files);
        else await sendFiles(files);
      }
    }catch(e){error(e)}
  };
  if(!phone)window.addEventListener("dragover",event=>{
    if(!event.dataTransfer?.types.includes("Files")||!shade.hidden||event.clientX<innerWidth-100)return;
    event.preventDefault();open();$("#drop")?.classList.add("over");
  },{signal});
  const track=()=>{lastActive=Date.now()};
  window.addEventListener("pointerdown",track,{signal,capture:true});
  window.addEventListener("keydown",e=>{
    track();
    if(e.key==="Escape"&&!shade.hidden)close();
  },{signal});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){sync();animate()}else if(options.compact)bridges.stop()},{signal});
  if(native){
    native.status().then(x=>model=x.model);
    native.addListener("share",event=>{share=event;if(unlocked())open()});
  }
  const interval=setInterval(sync,850);
  sync();
  return {open,close,present,navigate:perform,inbox,refresh:sync,plan:id=>{open();mission=id;reviewPlan("status").catch(error)},files:(parts,q,k)=>{open();explorer(parts,q,0,k||"").catch(error)},file:parts=>{open();openFile(parts).catch(error)},latest:()=>{open();perform("latest")},unlock:()=>{sync();if(share)open()},
    lock:()=>{ahead.clear();close();$("#arrival").hidden=true;},
    dispose(){disposed=true;clearInterval(interval);clearTimeout(refreshTimer);group.abort();close();host.remove()}};
};
