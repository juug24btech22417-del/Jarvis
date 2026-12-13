// Shared by the desktop dashboard and the installed phone WebView.
window.mountContinuity = function (options) {
  const {phone, unlocked, conversation, restore}=options;
  const JN=phone && window.JarvisNative;
  const native=phone ? window.Capacitor?.Plugins?.Continuity : undefined;
  const base="/api/continuity/";
  const assets=phone?"/":base;
  const host=document.createElement("div");
  document.body.append(host);
  const dom=host.attachShadow({mode:"open"});
  const $=selector=>dom.querySelector(selector);
  const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
  const icons={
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
    '<button aria-label="Close" data-act="close">'+icon("close")+'</button></header><div id="status" role="status"></div>'+
    '<div id="scroll"><div id="peers"><span id="desktop">'+icon("desktop")+'<b>Laptop</b><small></small></span><canvas></canvas><span id="phone">'+icon("phone")+'<b>Phone</b><small></small></span></div>'+
    '<div class="tools">'+Object.entries(tabs).map(([k,v])=>btn(k,v)).join("")+'</div><div id="pane"></div></div>'+
    '<input type="file" id="file"></section></div>';
  const pane=$("#pane"),shade=$("#shade");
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
  const peer=()=>data.devices.find(d=>d.id===peerId);
  const endpoint=op=>phone?JN.url(base+op):base+op;
  const message=(text="",error=false)=>{
    $("#status").className=error?"error":"";
    $("#status").textContent=text;
  };
  function error(e){message(e?.message||"Check your connection and try again.",true)}
  async function request(op,body) {
    const headers=phone?JN.headers():{};
    if(body) headers["Content-Type"]="application/json";
    const response=await fetch(endpoint(op),{method:body?"POST":"GET",headers,cache:"no-store",
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(op.startsWith("data?")||body?.action==="analyzePhoto"?120000:32000)})
      .catch(()=>{throw Error("Laptop unreachable. Start Jarvis and connect both devices to the same Wi-Fi.")});
    if(op.startsWith("data?") && response.ok && response.headers.get("content-type")?.includes("octet-stream"))return response;
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result)throw Error(result?.error||(response.status===403?"Pair again in Phone Remote.":"Couldn’t connect. Check Wi-Fi and reopen Jarvis."));
    return result;
  }
  const action=(name,extra)=>request("action",{action:name,peer:peerId,...extra});
  const bridges=window.jarvisBridges({phone,native,JN,$,pane,tabScreen,action,btn,row,message,esc,sendFile,signal});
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
      const state=i.savedAs?"Saved in Jarvis files":i.kind==="alert"?"Alert":i.at?(incoming?"Received":"Sent"):"Waiting for phone";
      return entry("read",i.kind,i.title,state+" · "+new Date(i.time).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})+
        (i.size!=null?" · "+(i.size/1048576).toFixed(2)+" MB":""),i.id);
    }).join("");
    const html=cards||"<p>Your shared items will appear here.</p>";
    const list=$("#history");
    if(list.cards!==html){list.cards=html;list.innerHTML=html}
  }
  function incoming(item) {
    if(!unlocked()||disposed)return;
    arriving=item.id;
    const a=$("#arrival");
    a.textContent=item.savedAs?"Saved in Jarvis files · "+item.savedAs:item.kind==="alert"?item.title:"Received · "+item.title;
    a.hidden=false;
    clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>a.hidden=true,7500);
    if(phone) JN.vibrate(20);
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
  async function sync(){
    if(syncing||disposed||document.hidden||!unlocked())return;
    syncing=true;
    try{
      const start=performance.now();
      const state=await request("sync?active="+Number(document.hasFocus() && Date.now()-lastActive<10000)+"&focus="+Number(document.hasFocus())+"&model="+encodeURIComponent(model));
      if(disposed || !unlocked() || document.hidden)return;
      lastSeen=Date.now();data=state;
      if(!peer())peerId=data.devices.length===1?data.devices[0].id:data.devices.filter(d=>d.online).length===1?data.devices.find(d=>d.online).id:"";
      badge();
      if(view==="send"&&!shade.hidden)history();
      for(const item of data.items){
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
        if(phone&&!mine&&item.kind==="file"){
          prefetch(item);
          setTimeout(land,Math.max(0,at-performance.now()+2310));
        }
        window.jarvisPassage({outgoing:mine,kind:item.kind,at,complete:land});
      }
    }catch(e){if(!shade.hidden && Date.now()-lastSeen>5500)error(e)}
    finally{syncing=false}
  }
  function tabScreen(which){
    bridges.stop();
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
    pane.innerHTML=(phone?"":'<button id="drop" data-act="file">'+icon("send")+'<span>Drop a file here<small>or click to select · up to 256 MB</small></span></button>')+
      '<div class="grid">'+tile("tab",phone?"Get laptop tab":"Send browser tab")+tile("file","Jarvis Drop")+
      tile("context",phone?"Get current item":"Send current item","desktop")+(phone?tile("agent","Computer Agent","task"):tile("inbox","Jarvis files","folder"))+
      tile("files","Laptop files","folder")+tile("latest","Latest PDF","download")+
      tile("camera",phone?"Camera":"Phone camera","camera")+tile("notices","Notifications","alert")+
      tile("clip","Send clipboard")+tile("chat","Send conversation")+'</div>'+
      row(btn("write","Link or note"),btn("download","Last download"))+
      (phone?row(btn("desktopClip","Get laptop clipboard")):"")+
      (phone?'<p class="fine">Items you send, including clipboard text, are saved in Desktop → Jarvis files.</p>':"")+
      '<h2>Transfers · last hour</h2><div id="history"></div><p class="fine">Use trusted Wi-Fi. History expires in one hour or when Jarvis restarts. Saved copies stay on the laptop.</p>';
    history();
  }
  function open(){
    if(!unlocked())return;
    shade.hidden=false;$("#arrival").hidden=true;
    message();badge();home();sync();
    if(share)showShare();
  }
  function close(){
    bridges.stop();clearTimeout(agentTimer);thumbnails?.disconnect();
    shade.hidden=true;message();seq++;pane.replaceChildren();share=null;
    doc?.destroy();doc=null;
    if(mediaURL)URL.revokeObjectURL(mediaURL);mediaURL=null;
    cancelAnimationFrame(frameId);
  }
  function textScreen(text=""){
    tabScreen("write");
    pane.innerHTML='<h2>Send to '+(phone?"laptop":"phone")+'</h2><textarea id="text" placeholder="Paste a link or write a note"></textarea>'+
      '<div class="row"><input id="seconds" type="number" min="0" placeholder="Video seconds"><input type="number" id="number" min="1" placeholder="PDF page"></div>'+
      row(btn("link","Send link","primary"),btn("note","Send note"))+row(btn("save","Save in Notes"),btn("remember","Remember"));
    $("#text").value=text;
  }
  function showShare(){
    if(share.error){message("Choose a single file or link, then share to Jarvis again.",true);share=null;return}
    if(share.file){
      tabScreen("share");
      pane.innerHTML='<h2>Share with laptop</h2><div class="card">'+esc(share.file)+'</div>'+row(btn("upload","Send file","primary"));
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
    share=null;home();message(item.kind==="music"?item.title:item.from==="phone"?receipt(item):phone?(item.open?"Opening on this phone…":"Received from laptop. Select it below."):peer()?.online?"Sent to your phone.":"Queued. Open Jarvis on the phone to receive it.");
    await sync();
  }
  async function sendFile(file){
    if(!file)return;
    if(file.size>268435456)throw Error("Choose a file under 256 MB.");
    if(!peerId)throw Error("Choose a phone in Devices.");
    message("Sending "+file.name+"…");
    const result=await new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open("POST",endpoint("file?peer="+encodeURIComponent(peerId)+"&name="+encodeURIComponent(file.name)));
      xhr.setRequestHeader("Content-Type","application/octet-stream");
      if(phone)for(const [k,v] of Object.entries(JN.headers()))xhr.setRequestHeader(k,v);
      xhr.upload.onprogress=e=>{if(e.lengthComputable)message("Sending · "+Math.round(e.loaded/e.total*100)+"%")};
      xhr.responseType="json";
      xhr.onload=()=>xhr.status===200?resolve(xhr.response):reject(Error(xhr.response?.error||"Transfer failed. Check the 256 MB limit, Wi-Fi and pairing."));
      xhr.timeout=300000;
      xhr.ontimeout=xhr.onerror=()=>reject(Error("Transfer interrupted. Check Wi-Fi and send again."));
      xhr.send(file);
    });
    home();message(phone?receipt(result):peer()?.online?"Sending to your phone…":"Queued. Open Jarvis on the phone.");await sync();
  }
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
      (native?'<h2>Background connection</h2><p>Keep a Wi-Fi link for transfers, Jarvis alerts and presence. An Android notification stays visible until disconnected.</p>'+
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
  async function read(id){
    const item=data.items.find(x=>x.id===id);
    if(!item)throw Error("This transfer expired. Send it again.");
    const token=tabScreen("detail");
    current=item.kind==="file"?item:await request("data?id="+id);
    if(seq!==token)return;
    let actions="",body=esc(current.text);
    switch(current.kind){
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
      case "clip":actions=row(btn("copy","Copy on this device","primary"));break;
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
    if(shade.hidden)open();
    await read(item.id);
    message();
    if(!current || current.id!==item.id || shade.hidden)return;
    if(auto&&native&&(/\.(?:docx|pptx|xlsx|heic|m4a|mov|mkv)$/i.test(item.title)||
      item.size>67108864&&/\.(?:pdf|mp4|webm|mp3|wav|png|jpe?g)$/i.test(item.title))){
      message("Saving in Downloads and opening…");
      await native.download({...auth(),name:item.title,id:item.id,open:true});
      message("Saved in Downloads.");return;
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
  async function openFile(parts,page){
    if(!unlocked())return;
    message("Getting file from laptop…");
    await action("openFile",{parts,page});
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
  async function click(act,ref){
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
    if(act==="choose"){peerId=ref;badge();return devices()}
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
      message("Sending file…");const result=await native.upload(auth());share=null;home();message(receipt(result));return sync();
    }
    if(act==="file")return $("#file").click();
    if(act==="tab"||act==="download"||act==="desktopClip")return send(act);
    if(act==="link")return send("link",{text:value(),seconds:Number($("#seconds").value),page:Number($("#number").value)});
    if(act==="note"||act==="memoryNote")return send("note",{text:ref||value()});
    if(act==="save"||act==="remember"){
      await action(act==="save"?"note":"memory",{text:value()});message(act==="save"?"Saved in Notes.":"Saved to Jarvis memory.");return;
    }
    if(act==="clip"){
      const text=native?(await native.clipboard()).text:await navigator.clipboard.readText();
      if(text?.length>48000)throw Error("Clipboard is too long. Send it as a text file.");
      return send("clip",{text});
    }
    if(act==="chat")return send("chat",{messages:conversation()});
    if(["task","job","savedNote"].includes(act))return send(act,{ref});
    if(act==="read"){const item=data.items.find(x=>x.id===ref);return item?.kind==="file"?receiveFile(item):read(ref)}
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
    if(act==="restore"){await restore(current);return close()}
    if(act==="visit")return openLink(current.text);
    if(act==="erase"){await request("erase",{id:current.id});data.items=data.items.filter(x=>x.id!==current.id);return home()}
    if(act==="pdf")return pdf();
    if(act==="nextPage"||act==="previousPage")return paintPage(reader+(act==="nextPage"?1:-1));
    if(act==="return")return send("return",{ref:current.id,page:reader});
    if(act==="get"){
      if(native){message("Saving…");await native.download({...auth(),name:current.title,id:current.id});message("Saved in Downloads.");}
      else {
        const a=document.createElement("a");a.download=current.title;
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
  $("#file").onchange=e=>{sendFile(e.target.files[0]).catch(error);e.target.value=""};
  shade.ondragover=e=>{e.preventDefault();$("#drop")?.classList.add("over")};
  shade.ondragleave=()=>$("#drop")?.classList.remove("over");
  shade.ondrop=e=>{e.preventDefault();$("#drop")?.classList.remove("over");if(e.dataTransfer.files.length!==1)return message("Drop one file at a time.",true);sendFile(e.dataTransfer.files[0]).catch(error)};
  if(!phone)window.addEventListener("dragover",event=>{
    if(!event.dataTransfer?.types.includes("Files")||!shade.hidden||event.clientX<innerWidth-100)return;
    event.preventDefault();open();$("#drop")?.classList.add("over");
  },{signal});
  const track=()=>{lastActive=Date.now()};
  window.addEventListener("pointerdown",track,{signal,capture:true});
  window.addEventListener("keydown",e=>{
    track();
    if(e.key==="Escape"&&!shade.hidden)close();
    if(!phone && e.altKey && e.shiftKey && e.key.toLowerCase()==="j")open();
  },{signal});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){sync();animate()}},{signal});
  if(native){
    native.status().then(x=>model=x.model);
    native.addListener("share",event=>{share=event;if(unlocked())open()});
  }
  const interval=setInterval(sync,850);
  sync();
  return {open,close,refresh:sync,plan:id=>{open();mission=id;reviewPlan("status").catch(error)},files:(parts,q,k)=>{open();explorer(parts,q,0,k||"").catch(error)},file:parts=>{open();openFile(parts).catch(error)},latest:()=>{open();perform("latest")},unlock:()=>{sync();if(share)open()},
    lock:()=>{ahead.clear();close();$("#arrival").hidden=true;},
    dispose(){disposed=true;clearInterval(interval);clearTimeout(refreshTimer);group.abort();close();host.remove()}};
};
