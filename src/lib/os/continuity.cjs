// Continuity is mounted behind the same pairing middleware as Phone Remote.
// Unpaired requests can only come from the loopback desktop server.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const run = require("node:util").promisify(execFile);
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const base = process.env.JARVIS_APP_URL || "http://127.0.0.1:3000";
const limit = 256 * 1024 * 1024;
const remoteFiles = require("./remoteFiles.cjs");
const keyboard = require("./phoneKeyboard.cjs");
const folders = require("./folderTransfer.cjs");
const inbox = require("./phoneInbox.cjs");
const files = remoteFiles.create(process.env.JARVIS_LIBRARY_ROOT || os.homedir());
const ttl = 3600000;
const fail = message => { throw new Error(message); };
const short = (x,n=240) => typeof x === "string" ? x.trim().slice(0,n) : "";
const pageNumber = x => Math.min(100000, Math.max(1, Math.floor(Number(x) || 1)));
const filename = name => short(name,160).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[. ]+|[. ]+$/g, "") || "Jarvis file";
function link(raw,seconds,page) {
  let url;
  try { url = new URL(raw); } catch { fail("Enter a complete https link or share a browser tab."); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 6000)
    fail("Use a plain web address without sign-in details.");
  if (seconds > 0 && Number.isFinite(+seconds) && /(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)) {
    url.searchParams.delete("start");
    url.searchParams.set("t", Math.floor(seconds)+"s");
  }
  if (page && /\.pdf$/i.test(url.pathname)) url.hash = "page="+pageNumber(page);
  return url.href;
}
async function api(route,body,method="POST") {
  const r = await fetch(base+"/api/"+route, {
    method: body ? method : "GET", body: body && JSON.stringify(body),
    headers: {"Content-Type":"application/json"}, signal: AbortSignal.timeout(route==="screenshot/analyze"?90000:24000)
  }).catch(()=>null);
  const result = await r?.json().catch(()=>null);
  if (!r?.ok || !result || result.success === false)
    fail(route === "spotify" ? "Open Spotify on both devices and connect your Spotify Premium account in Jarvis. Then refresh devices." :
      route==="screenshot/analyze"?"Image analysis failed. Check your Jarvis vision provider and connection, then retry.":
      "Couldn’t reach " + route.split("?")[0] + ". Open Jarvis on the laptop and retry.");
  return result;
}
async function windows(action,handle=0) {
  try {
    const {stdout} = await run("powershell.exe", ["-NoProfile","-NonInteractive","-File",
      path.join(process.cwd(),"scripts","continuity.ps1"),action,String(handle)],{timeout:9500,windowsHide:true,encoding:"utf8"});
    return JSON.parse(stdout);
  } catch { fail("Windows couldn’t read that activity. Keep the app visible or share a link directly."); }
}
function mount(app,ctx) {
  const items = new Map(), peers = new Map(), creating = new Map();
  const phones = () => ctx.listDevices().filter(d=>d.scope==="remote");
  const folder = path.join(os.tmpdir(),"jarvis-drop-"+randomUUID());
  process.once("exit",()=>{
    for(const item of items.values())if(item.file)try{fs.unlinkSync(item.file)}catch{}
    try{fs.rmdirSync(folder)}catch{}
  });
  const prefix = "/api/continuity/";
  const desktop = {seen:0,active:0};
  const sideFile=path.join(process.env.JARVIS_LIBRARY_ROOT||os.homedir(),".jarvis-spatial.json");
  let side="right";
  try{const saved=JSON.parse(fs.readFileSync(sideFile,"utf8"));if(["off","left","right"].includes(saved.side))side=saved.side}catch{}
  let nextStage=0, used=0;
  const peer = id => {
    if (!peers.has(id)) peers.set(id,{seen:0,active:0,connected:0,near:false,arrive:"",leave:""});
    return peers.get(id);
  };
  function target(id) {
    const list=phones();
    if (id && list.some(d=>d.id===id)) return id;
    const active = list.filter(d=>Date.now()-peer(d.id).connected<20000);
    if (!id && active.length===1) return active[0].id;
    if (!id && list.length===1) return list[0].id;
    fail(list.length ? "Select a paired phone in Continuity." : "Pair your phone in Phone Remote first.");
  }
  function remove(item) {
    if (!items.delete(item.id) || !item.file) return;
    used -= item.size;
    fs.promises.unlink(item.file).catch(()=>{});
  }
  function find(id,key) {
    const item=items.get(key);
    return item && (!id || item.peer===id) && Date.now()-item.time<ttl ? item : null;
  }
  function add(id,from,fields) {
    const item = {id:randomUUID(),peer:target(id),from,time:Date.now(),at:0,...fields};
    items.set(item.id,item);
    const list = [...items.values()].filter(x=>x.peer===item.peer);
    if(list.length>35) remove(list[0]);
    return item;
  }
  function metadata(item) {
    const {file,text,messages,tree,...info}=item;
    return info;
  }
  async function deliver(id,from,fields) {
    if(from!=="phone")return add(id,from,fields);
    let item;
    try{
      const name=await inbox.save(fields,async()=>{
        item=add(id,from,{...fields,pending:true});
        stage(item);
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,item.at+2310-Date.now())));
        if(!find(id,item.id))fail("Transfer cancelled.");
        target(id);
      });
      if(Array.isArray(name)){
        item.batch.forEach((part,i)=>part.savedAs=name[i]);
        item.savedAs=name.length+" files";
      }else item.savedAs=name;
      item.pending=false;
      try{inbox.open(item)}catch{item.openError="Saved. Choose a default app in Windows to open this file."}
      return item;
    }catch(e){if(item)items.delete(item.id);throw e}
  }
  function content(id,from,b) {
    const air=b.air===true;
    const kind=b.kind, text=kind==="clip" && typeof b.text==="string"?b.text.slice(0,48000):short(b.text,48000), title=short(b.title,128);
    if (kind==="link") {
      const url=link(text,b.seconds,b.page);
      return deliver(id,from,{air,kind,text:url,title:title||new URL(url).hostname,open:b.open===true && from==="desktop"});
    }
    if (kind==="chat") {
      const messages=(Array.isArray(b.messages)?b.messages:[]).slice(-16)
        .filter(x=>["user","assistant"].includes(x?.role) && short(x.content))
        .map(x=>({role:x.role,content:short(x.content,2800)}));
      if (!messages.length) fail("Start a Jarvis conversation first.");
      return deliver(id,from,{air,kind,messages,title:"Jarvis conversation · "+messages.length+" messages"});
    }
    if (!["clip","note","alert"].includes(kind)||!text) fail("Type or paste something to share.");
    if(kind==="alert" && from==="phone") fail("Send a note instead.");
    return deliver(id,from,{air,kind,text,title:title||({clip:"Clipboard",note:"Shared note",alert:"Jarvis alert"})[kind]});
  }
  // A bundle is a length-prefixed UTF-8 directory and raw file bytes.
  // No archive expansion, absolute paths or full-file buffers.
  async function batchInfo(file,size){
    const handle=await fs.promises.open(file,"r");
    try{
      const prefix=Buffer.alloc(4);
      await handle.read(prefix,0,4,0);
      const length=prefix.readUInt32BE();
      if(!length||length>65536||length+4>size)throw Error();
      const bytes=Buffer.alloc(length);
      if((await handle.read(bytes,0,length,4)).bytesRead!==length)throw Error();
      const entries=JSON.parse(bytes.toString("utf8"));
      if(!Array.isArray(entries)||entries.length<2||entries.length>35)throw Error();
      const batch=entries.map(entry=>{
        if(!Number.isSafeInteger(entry.size)||entry.size<0||entry.size>limit||typeof entry.name!=="string")throw Error();
        return {name:filename(path.win32.basename(entry.name)),size:entry.size};
      });
      const offset=4+length;
      if(batch.reduce((n,f)=>n+f.size,offset)!==size)throw Error();
      return {kind:"batch",title:batch.length+" files",batch,offset,size,file};
    }catch{fail("Incomplete file group. Choose 2–35 files up to 256 MB each and send again.")}
    finally{await handle.close()}
  }
  async function store(id,from,stream,name,page,batchSize=1,bundle=false,air=false,spatial="") {
    const file=path.join(folder,randomUUID());
    fs.mkdirSync(folder,{recursive:true});
    let size=0;
    const count=new Transform({transform(buf,enc,cb){
      if ((!bundle&&size+buf.length>limit) || used+buf.length>2*limit) return cb(new Error("File too large"));
      size+=buf.length;used+=buf.length;cb(null,buf);
    }});
    let complete=false;
    try {
      await pipeline(stream,count,fs.createWriteStream(file,{flags:"wx"}));
      complete=true;
      if(bundle==="tree")return await deliver(id,from,{air,spatial,...await folders.read(file,size)});
      if(bundle)return await deliver(id,from,{air,spatial,...await batchInfo(file,size)});
      const title=filename(typeof name==="string"?path.win32.basename(name):"");
      return await deliver(id,from,{air,spatial,kind:"file",title,size,file,page:pageNumber(page),
        ...(Number.isInteger(batchSize)&&batchSize>1&&batchSize<=35?{batchSize}:{})});
    } catch (err) {
      used-=size;
      await fs.promises.unlink(file).catch(()=>{});
      if(complete)throw err;
      fail("Transfer interrupted. Check Wi-Fi, free space and the 256 MB file limit.");
    }
  }
  async function laptopFile(id,parts,page,open=false,air=false) {
    const {file,stat}=await files.resolve(parts);
    if(!stat.isFile()) fail("Choose a regular file.");
    if(stat.size>limit) fail("Choose a file under 256 MB.");
    const item=await store(id,"desktop",fs.createReadStream(file),parts.at(-1),page,1,false,air);
    item.open=open;
    return item;
  }
  async function laptopBatch(id,list,open=false,air=false) {
    if(!Array.isArray(list)||list.length<2||list.length>35) fail("Choose 2–35 files.");
    const resolved=[];
    for(const parts of list){
      const {file,stat}=await files.resolve(parts);
      if(!stat.isFile()) fail("Select regular files only.");
      if(stat.size>limit) fail("Each file must be under 256 MB.");
      resolved.push({file,name:filename(path.win32.basename(parts.at(-1)||"file")),size:stat.size});
    }
    const headerBuf=Buffer.from(JSON.stringify(resolved.map(x=>({name:x.name,size:x.size}))),"utf8");
    const lenBuf=Buffer.alloc(4);
    lenBuf.writeUInt32BE(headerBuf.length,0);
    const { Readable } = require("node:stream");
    async function* bundleStream(){
      yield lenBuf;
      yield headerBuf;
      for(const entry of resolved){
        for await(const chunk of fs.createReadStream(entry.file)) yield chunk;
      }
    }
    const item=await store(id,"desktop",Readable.from(bundleStream()),null,1,resolved.length,true,air);
    item.open=open;
    return item;
  }
  async function latest(id,pdf) {
    return laptopFile(id,await files.newest(pdf?"pdf":"file"),1,pdf);
  }
  const agent=require("./phoneAgent.cjs")({ctx,api,latest});
  let foregroundWindow;
  async function captureContext(foreground=false,handleOverride=0){
    let t;
    if(foreground){
      foregroundWindow??=require("koffi").load("user32.dll").func("uintptr_t __stdcall GetForegroundWindow()");
      const current=Number(foregroundWindow());
      t=current?await windows("context",current):{};
      if(t.blocked==="private")fail("Private browser windows can’t be shared through Air Handoff.");
      if(t.jarvisPanel){
        const saved=Number(handleOverride)||0;
        t=saved?await windows("context",saved):{};
        if(t.blocked==="private")fail("Private browser windows can’t be shared through Air Handoff.");
      }
      // If the focused window isn't a shareable item (e.g. taskbar, desktop, IDE, or minimized panel),
      // scan visible top-level windows in Z-order for the frontmost shareable app.
      if(!t.file && !(Array.isArray(t.files) && t.files.length) && !t.name && !t.url){
        t=await windows("context",0);
        if(t.blocked==="private")fail("Private browser windows can’t be shared through Air Handoff.");
      }
    }else t=await windows("context",0);
    const pick=async parts=>{
      const {stat}=await files.resolve(parts);
      if(!stat.isFile())fail("Select one file, then repeat the gesture.");
      if(stat.size>limit)fail("This file is over 256 MB. Share a link or choose a smaller file.");
      return {parts,page:t.page,title:parts.at(-1)};
    };
    if(Array.isArray(t.files) && t.files.length){
      const root=process.env.JARVIS_LIBRARY_ROOT||os.homedir();
      const batchParts=[];
      for(const fp of t.files.slice(0,35)){
        if(!path.isAbsolute(fp)||fp.startsWith("\\\\"))fail("Open local files in one of your shared folders.");
        const parts=path.relative(root,fp).split(path.sep);
        const {stat}=await files.resolve(parts);
        if(!stat.isFile())fail("Select regular files only, then repeat the gesture.");
        if(stat.size>limit)fail("Each file must be under 256 MB.");
        batchParts.push(parts);
      }
      if(batchParts.length===1)return {parts:batchParts[0],page:t.page,title:batchParts[0].at(-1)};
      return {batchParts,title:batchParts.length+" files"};
    }
    if(t.file){
      const root=process.env.JARVIS_LIBRARY_ROOT||os.homedir();
      if(!path.isAbsolute(t.file)||t.file.startsWith("\\\\"))fail("Open a local file in one of your shared folders.");
      const parts=path.relative(root,t.file).split(path.sep);
      return pick(parts);
    }
    if(t.name){
      const parts=await files.uniqueFile(t.name);
      if(parts)return pick(parts);
      fail("Couldn’t verify a unique file for this window. Select just that file in File Explorer and repeat the gesture.");
    }
    if(t.url)return {kind:"link",text:link(t.url,t.seconds,t.page),title:t.title||new URL(t.url).hostname,open:true};
    fail("Select one or more items in File Explorer, or bring a supported document, photo, video, or browser tab to the front.");
  }
  async function context(id){
    const selected=await captureContext();
    return selected.parts?laptopFile(id,selected.parts,selected.page,true):content(id,"desktop",selected);
  }
  async function tab(id,open) {
    const t=await windows("tab");
    if(!t.url) fail("Keep your browser open on the laptop with its address bar visible, or paste a link.");
    return content(id,"desktop",{kind:"link",text:t.url,seconds:t.seconds,page:t.page,title:t.title,open});
  }
  async function spotify(id,from,deviceId,toPhone) {
    const data=await api("spotify",{action:"devices"});
    const list=(data.devices?.devices||[]).filter(d=>d.id && !d.is_restricted);
    const candidates=list.filter(d=>deviceId?d.id===deviceId:d.type?.toLowerCase()===(toPhone?"smartphone":"computer"));
    if (candidates.length!==1) fail("Open Spotify on your destination, then select the device under Now playing.");
    const dest=candidates[0];
    await api("spotify",{action:"transfer",deviceId:dest.id});
    return add(id,from,{kind:"music",title:"Spotify · "+dest.name,text:"Playback transferred to "+dest.name});
  }
  async function record(id,from,b) {
    if(b.kind==="context")return context(id);
    if(b.kind==="tab") return tab(id,!!b.open);
    if(b.kind==="download" || b.kind==="pdf") return latest(id,b.kind==="pdf");
    if(b.kind==="desktopClip") {
      const {text}=await windows("clipboard");
      if(!text) fail("Copy some text on the laptop first.");
      return content(id,"desktop",{kind:"clip",text});
    }
    if (b.kind==="spotify") return spotify(id,from,b.deviceId,b.toPhone);
    if (b.kind==="task" || b.kind==="job") {
      const tasks=b.kind==="task"?await api("tasks"):(await api("agent?summary=1")).jobs;
      const task=tasks.find(t=>t.id===b.ref) || (!b.ref && tasks[0]);
      if(!task) fail("Choose a current task or mission.");
      return deliver(id,from,{kind:b.kind,ref:task.id,title:short(task.title||task.goal),text:short(task.description||task.status,4000)});
    }
    if(b.kind==="savedNote") {
      const note=await api("notes",{action:"read",filename:b.ref});
      return content(id,from,{kind:"note",text:note.content,title:note.filename});
    }
    if(b.kind==="return") {
      const item=find(id,b.ref);
      if(!item || item.kind!=="file") fail("This document has expired. Please send it again.");
      return store(id,from,fs.createReadStream(item.file),item.title,b.page);
    }
    return content(id,from,b);
  }

  async function command(raw,device,messages=[]) {
    const text=raw.trim().replace(/^(?:hey\s+)?jarvis[,\s]+/i,"").replace(/[.!?]+$/,"").replace(/^(?:can|could|would) you (?:please )?/i,"");
    const mission=await agent.command(device,text);
    if(mission)return mission;
    if(/^(?:please )?(?:continue|send|move|share|transfer|hand ?off|open|resume) (?:it|this|that|the current)(?: (?:file|photo|image|picture|document|pdf|video|tab|page|website|window))? (?:(?:over )?(?:to|on) (?:my |the )?(?:phone|mobile|android)|here)$/i.test(text)){
      const item=await context(target(device));
      return {handoff:item.id,reply:"Sent "+item.title+" to your phone."};
    }
    const query=remoteFiles.intent(text);
    if(query && (device || /\b(phone|mobile|android)\b/i.test(text)) && !/\b(?:to|on) (?:my |the )?(?:computer|pc|laptop)\b/i.test(text.replace(/(?:from|on) my laptop.*(?:to|on) my phone/i,""))) {
      const id=target(device);
      const parts=query.folder?[query.folder]:[];
      if(query.kind&&!query.newest)return {reply:"Showing matching laptop files.",view:"files",parts,query:query.query,kind:query.kind};
      let selected;
      if(query.newest) selected=await files.newest(query.kind,query.folder,query.query);
      else if(query.query){
        const list=await files.list(parts,query.query);
        const matches=list.entries.filter(x=>!x.dir);
        if(matches.length===1 && !list.more && !list.limited) selected=matches[0].parts;
      }
      if(!selected)return {reply:"Choose a file in the remote explorer.",view:"files",parts,query:query.query||""};
      const item=await laptopFile(id,selected,query.page,true);
      return {reply:"Opening "+item.title+" on your phone.",handoff:item.id};
    }
    const m=text.match(/^(?:please )?(continue|send|move|transfer|hand off|handoff|share|take|resume|open)\s+(.+?)(?:\s+(?:over )?(?:to|on|with)\s+(?:my |the )?(phone|mobile|android|laptop|computer|pc)|\s+here)$/i)
      || text.match(/^(send) (?:me )?(?:the )?(file I just downloaded|latest download|last download|latest pdf)$/i);
    if(!m) return null;
    const what=m[2].toLowerCase().replace(/^(my |this |the |current )/,"");
    let b;
    if(/^(this|it|here|that|tab|page|website|link|browser tab|video|youtube video|reading|reading here|video here)$/.test(what)) b={kind:"tab",open:true};
    else if(/^(spotify|music|song|playback|track|spotify playback)$/.test(what)) b={kind:"spotify"};
    else if(/^(file i just downloaded|last download|download|latest download|downloaded file)$/.test(what)) b={kind:"download"};
    else if(/^(pdf|latest pdf|document)$/.test(what)) b={kind:"pdf"};
    else if(/^(conversation|chat|conversation with me)$/.test(what)) b={kind:"chat",messages};
    else if(/^(task|mission|jarvis task)$/.test(what)) b={kind:what==="mission"?"job":"task"};
    else if(/^(clipboard|copied text)$/.test(what)) b={kind:"desktopClip"};
    else if(/^(note|latest note)$/.test(what)) b={kind:"savedNote"};
    else if(/^https?:\/\//i.test(m[2])) b={kind:"link",text:m[2],open:true};
    else return null;
    const id=target(device);
    const toPhone=b.toPhone=!/^(laptop|computer|pc)$/i.test(m[3]||"");
    if (!toPhone && ["tab","desktopClip","pdf","download"].includes(b.kind))
      return {reply:"On your phone, use Share → Jarvis, or choose a file or clipboard in Continuity.",view:"continuity"};
    if(b.kind==="savedNote") {
      const list=await api("notes",{action:"list"});
      b.ref=list.notes.filter(n=>n.filename.endsWith(".txt")).sort((a,b)=>Date.parse(b.modified)-Date.parse(a.modified))[0]?.filename;
      if(!b.ref) fail("Create a note in Jarvis first.");
    }
    if(b.kind==="chat" && toPhone && device) b.messages=peer(id).chat||desktop.chat||[];
    const item=await record(id,toPhone?"desktop":"phone",b);
    if(item.savedAs)return {reply:"Saved in Desktop → Jarvis files as "+item.savedAs+".",handoff:item.id};
    return {reply:item.kind==="music"?item.text:"Sent to your "+(toPhone?"phone":"laptop")+". Open Continuity to pick it up.",handoff:item.id};
  }
  // Use the foreground desktop view when available. Otherwise a local,
  // click-through Electron window paints the same particle sequence.
  function stage(item) {
    if(item.at) return;
    const now=Date.now();
    // Play the transparent click-through Electron particle animation on the laptop
    // whenever Continuity isn't focused (including minimized Air Handoffs).
    const overlay=(!!item.spatial||!!item.air||!(now-desktop.focused<3500)) && process.platform==="win32" && !process.env.JARVIS_NO_HANDOFF_WINDOW;
    const exe=path.join(process.cwd(),"node_modules","electron","dist","electron.exe");
    item.at=Math.max(now+(overlay?2100:1150),nextStage);
    nextStage=item.at+3100;
    if(!overlay || !fs.existsSync(exe)) return;
    item.overlay=true;
    const show=()=>{
      if(!items.has(item.id))return;
      const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
      const child=spawn(exe,[path.join(process.cwd(),"overlay","handoff.js"),item.from,String(item.at),item.kind,item.air?"1":"0",item.spatial||"none"],{windowsHide:true,stdio:"ignore",env});
      child.once("error",()=>{item.overlay=false;});
      child.unref();
    };
    setTimeout(show,Math.max(0,item.at-now-2100)).unref();
  }
  function presence(id,now) {
    const p=peer(id);
    const near=now-p.connected<90000;
    if(p.near===near) return;
    p.near=near;
    const action=near?p.arrive:p.leave;
    if(!action) return;
    if(action==="notify") add(id,"desktop",{kind:"alert",title:near?"Phone connected":"Phone left Wi-Fi",text:near?"Welcome back.":"Jarvis lost contact with your phone."});
    else if(action==="mute") require("./volume.cjs").setMasterVolume(0);
    else if(near && Object.hasOwn(ctx.apps,action)) ctx.launchApp(action).catch(()=>{});
  }
  setInterval(()=>{
    const now=Date.now(), valid=new Set(phones().map(d=>d.id));
    for(const item of items.values()) if(now-item.time>ttl || !valid.has(item.peer)) remove(item);
    for(const id of peers.keys()) {
      if(!valid.has(id)) peers.delete(id);
      else try{
        const p=peer(id);
        if(p.keyboard&&!keyboard.active(p.keyboard))keyboard.reset(p);
        if(p.notices&&now-p.notices.at>10000){delete p.notices;delete p.reply}
        if(p.camera&&now-p.camera.at>90000)delete p.camera;
        presence(id,now);
      }catch{}
    }
  },10000).unref();
  function route(method,op,fn) {
    app[method](prefix+op,async(req,res)=>{
      try {
        const value=await fn(req,res,req.remoteId,req.body||{});
        if(!res.headersSent && value) res.json(value);
      } catch(err) {
        if(!res.headersSent && !res.destroyed) res.status(400).json({error:err.code?"Operation failed. Check the laptop connection and try again.":err.message});
      }
    });
  }
  route("get","sync",(req,res,id)=>{
    const now=Date.now(), self=id?peer(id):desktop;
    const island=!id&&req.query.island==="1";
    const background=req.query.background==="1";
    if(!background&&!island) self.seen=now;
    if(req.query.focus==="1") self.focused=now;
    if(req.query.active==="1") self.active=now;
    if(id) {
      self.connected=now;
      if(req.query.model) self.model=short(req.query.model,40);
      presence(id,now);
    }
    const list=[...items.values()].filter(i=>(!id||i.peer===id)&&now-i.time<ttl);
    if(id && !background) {
      const next=list.find(i=>!i.at && i.kind!=="alert");
      if(next && nextStage<now+2200) stage(next);
    }
    if(background) {
      if (id && req.query.receive==="1") {
        // Give foreground sync first choice so it keeps the two-screen animation.
        const canSaveFolders=req.query.folders==="1";
        const item = list.find(i => i.from==="desktop" && !i.received && (canSaveFolders||i.kind!=="folder") &&
          (i.background || (!i.at && (i.kind!=="alert" || i.time>self.seen))));
        if (!item && !canSaveFolders && now-self.seen>=3500) {
          const waiting=list.find(i=>i.from==="desktop"&&i.kind==="folder"&&!i.at);
          return {now,waiting:waiting&&metadata(waiting)};
        }
        const waitMs = item?.air ? 1200 : 3500;
        if (!item || (!item.background && (now-self.seen<waitMs || nextStage>now+2200))) return {now};
        item.background=true;
        if (item.kind!=="alert") stage(item);
        return {now,item:metadata(item)};
      }
      const last=list.filter(i=>i.from==="desktop").at(-1);
      return {latest:last&&!last.at ? last.id : ""};
    }
    const devices=phones().filter(d=>!id||d.id===id).map(d=>{
      const p=peer(d.id);
      return {id:d.id,name:p.model||d.address,online:now-p.connected<20000,keyboard:!id&&keyboard.active(p.keyboard)?p.keyboard.session:null,active:p.active,seen:p.seen,arrive:p.arrive,leave:p.leave,alerts:!!p.alerts};
    });
    if(island){
      const last=list.filter(i=>i.kind!=="alert").at(-1);
      return {now,side,request:desktop.request&&now-desktop.request.at<3500?desktop.request:null,devices:devices.map(({name,id,online,keyboard})=>({name,id,online,keyboard:!!keyboard})),
        latest:last&&now-last.time<30000?{id:last.id,from:last.from,kind:last.kind,at:last.at,spatial:last.spatial,pending:last.pending,count:last.batch?.length}:null};
    }
    return {now,side,host:os.hostname(),desktopActive:desktop.active,desktopSeen:desktop.seen,devices,items:list.map(metadata).reverse()};
  });
  route("post","received",(req,res,id,b)=>{
    const item=id && find(id,b.id);
    if(!item || !item.background || item.from!=="desktop")fail("This transfer is unavailable.");
    item.received=true;
    return {ok:true};
  });
  route("post","send",async(req,res,id,b)=>metadata(await record(target(id||b.peer),id?"phone":"desktop",b)));
  route("post","file",async(req,res,id)=>{
    if(!req.is("application/octet-stream")) fail("Choose a file to send.");
    const bundle=req.query.tree==="1"?"tree":req.query.bundle==="1";
    const length=Number(req.headers["content-length"]);
    if(!bundle && length>limit) fail("Choose a file under 256 MB.");
    if(length+used>2*limit)fail("Not enough transfer space. Clear older transfers and try again.");
    const key=target(id||req.query.peer);
    if(creating.has(key)) fail("Finish the previous file transfer first.");
    const spatial=req.query.spatial==="1";
    if(spatial&&side==="off")fail("Choose Left or Right in Spatial Drop before sending.");
    if(spatial&&!id&&Date.now()-peer(key).connected>=20000)fail("Your phone went offline. Reconnect it and drop the files again.");
    creating.set(key,true);
    try { return metadata(await store(key,id?"phone":"desktop",req,req.query.name,req.query.page,Number(req.query.batch),bundle,req.query.air==="1",spatial?side:"")); }
    finally {creating.delete(key);}
  });
  route("get","data",(req,res,id)=>{
    const item=find(id,req.query.id);
    if(!item) fail("Transfer expired. Ask the other device to send it again.");
    if(item.pending)fail("This item is still arriving. Try again in a moment.");
    if(!item.file) return item;
    res.set("X-Content-Type-Options","nosniff");
    res.set("Content-Security-Policy","default-src 'none'; sandbox");
    if(item.kind==="folder"&&req.query.tree!=="1")return folders.zip(item,res);
    let start=item.kind==="folder"?0:item.offset||0, length=item.size-start, name=item.title;
    if(item.kind==="batch" && req.query.index!==undefined){
      const index=Number(req.query.index);
      if(!Number.isInteger(index)||index<0||index>=item.batch.length)fail("Choose a file from the group.");
      start+=item.batch.slice(0,index).reduce((n,f)=>n+f.size,0);
      length=item.batch[index].size;name=item.batch[index].name;
    }
    res.type("application/octet-stream").attachment(name).type("application/octet-stream");
    res.set("Content-Length",String(length));
    if(!length){res.end();return}
    fs.createReadStream(item.file,{start,end:start+length-1}).on("error",()=>res.destroy()).pipe(res);
  });
  route("post","erase",(req,res,id,b)=>{
    const item=find(id,b.id);
    if(item) remove(item);
    return {ok:true};
  });
  route("post","command",async(req,res,id,b)=>await command(short(b.text,2000),id||b.peer,b.messages)||{unhandled:true});
  route("post","presence",(req,res,id,b)=>{
    if(id) fail("Set arrival and departure rules on your laptop.");
    const p=peer(target(b.peer));
    p.arrive=Object.hasOwn(ctx.apps,b.arrive) || b.arrive==="notify"?b.arrive:"";
    p.leave=["mute","notify"].includes(b.leave)?b.leave:"";
    return {ok:true};
  });
  route("post","action",async(req,res,id,b)=>{
    switch(b.action){
      case "openPanel":
        if(id||!["keyboard","spatial","send"].includes(b.view))fail("Open Continuity from the laptop.");
        desktop.request={id:randomUUID(),at:Date.now(),view:b.view};
        return {ok:true};
      case "keyboardPoll":
        if(!id)fail("Select the Jarvis keyboard on your phone.");
        return keyboard.poll(peer(id),b,res);
      case "keyboardType":
        if(id)fail("Type from the laptop panel.");
        return keyboard.type(peer(target(b.peer)),b);
      case "keyboardInsert": {
        // Phone app, or the laptop Orb: type text at the cursor of the phone's
        // Jarvis Universal Keyboard. Text comes from the caller, or — when the
        // phone asks for the laptop clipboard — from the laptop clipboard.
        const dest=target(id||b.peer);
        let text=short(typeof b.text==="string"?b.text:"",2048);
        if(!text){
          const clip=await windows("clipboard");
          text=short(clip&&clip.text||"",2048);
        }
        if(!text)fail("Copy some text on the laptop first.");
        const key=b.key==="line"?"line":"text";
        return keyboard.type(peer(dest),{session:peer(dest).keyboard&&peer(dest).keyboard.session,key,text});
      }
      case "spatialSide":
        if(!["left","right","off"].includes(b.side))fail("Choose Left, Right or Off.");
        fs.writeFileSync(sideFile,JSON.stringify({side:b.side}));
        side=b.side;
        return {side};
      case "air":return require("./airHandoff.cjs").airHandoff(peer(target(id||b.peer)),id?"phone":"desktop",b);
      case "airContext":
        if(id)fail("Choose Current item on the laptop.");
        return captureContext(true,Number(b.handle)||0);
      case "analyzePhoto":{
        if(!id||typeof b.image!=="string"||!b.image.startsWith("data:image/jpeg;base64,"))fail("Take a photo first.");
        const d=await api("screenshot/analyze",{image:b.image,mode:b.ocr?"ocr":"analyze",query:b.ocr?"":short(b.question,500)||"Explain the question shown in this photo and work through its solution."});
        return {text:d.analysis};
      }
      case "cameraOffer":case "cameraEnd":case "cameraGet":case "cameraAnswer":case "cameraCheck":{
        const p=peer(target(id||b.peer));
        if(b.action==="cameraEnd"&&id){p.camera=null;return {ok:true}}
        if(b.action==="cameraOffer"&&id){
          const sdp=short(b.sdp,60000);
          if(!sdp.startsWith("v=0")||sdp.includes("m=audio"))fail("Choose video only.");
          p.camera={id:randomUUID(),sdp:sdp+"\r\n",at:Date.now()};
          return {id:p.camera.id};
        }
        const c=p.camera;
        if(!c||Date.now()-c.at>90000)return {};
        if(b.action==="cameraGet"&&!id)return {id:c.id,sdp:c.sdp};
        if(b.id!==c.id)return {};
        if(b.action==="cameraAnswer"&&!id){c.answer=short(b.sdp,60000)+"\r\n";return {ok:true}}
        if(b.action==="cameraCheck"&&id)return {answer:c.answer};
        fail("Only the paired devices can start this stream.");
      }
      case "noticeList":case "noticeShare":case "noticeReply":case "noticeClear":{
        const p=peer(target(id||b.peer));
        if(b.action==="noticeClear"&&id){delete p.notices;delete p.reply;return {ok:true}}
        if(b.action==="noticeShare"&&id){
          p.notices={at:Date.now(),list:b.entries.slice(0,12).map(n=>({id:short(n.id),app:short(n.app),title:short(n.title),body:short(n.body,350),reply:!!n.reply}))};
          const reply=p.reply;delete p.reply;return {reply};
        }
        if(!id){
          const list=p.notices&&Date.now()-p.notices.at<9000?p.notices.list:[];
          if(b.action==="noticeList")return {list};
          if(b.action==="noticeReply"&&list.some(n=>n.id===b.id&&n.reply)&&short(b.text)){
            p.reply={id:b.id,text:short(b.text,450)};return {ok:true};
          }
        }
        fail("Open Notifications on the phone and refresh.");
      }
      case "network":{
        const list=Object.values(os.networkInterfaces()).flat().filter(i=>i.family==="IPv4"&&!i.internal);
        const vpn=Object.entries(os.networkInterfaces()).filter(([name])=>/tailscale/i.test(name)).flatMap(([,addresses])=>addresses||[]).find(i=>/^100\./.test(i.address)&&Number(i.address.split(".")[1])>=64&&Number(i.address.split(".")[1])<128);
        return {vpn:vpn?.address,adapters:list.filter(i=>i.mac!=="00:00:00:00:00:00").map(i=>({mac:i.mac,ip:i.address}))};
      }
      case "plan":case "approvePlan":case "cancelPlan":case "status":case "answerPlan":
        return agent.action(id,b);
      case "inbox": {
        if(id)fail("Open Jarvis files on the laptop.");
        const dir=await inbox.directory();
        const child=spawn("explorer.exe",[dir],{stdio:"ignore",windowsHide:true});
        await new Promise((resolve,reject)=>{child.once("spawn",resolve);child.once("error",reject)});
        child.unref();
        return {ok:true};
      }
      case "files": return files.list(b.parts,short(b.query,180),b.offset,{kind:short(b.kind),sort:short(b.sort)});
      case "thumbnail": {
        const {file,stat}=await files.resolve(b.parts);
        if(stat.size>20000000||!/\.(?:jpe?g|webp|png)$/i.test(file))fail("No thumbnail");
        const image=await require("sharp")(file,{limitInputPixels:50000000}).rotate().resize(108,108,{fit:"cover"}).jpeg({quality:75}).toBuffer();
        return {image:"data:image/jpeg;base64,"+image.toString("base64")};
      }
      case "openFolder":{
        const dest=target(id||b.peer);
        if(creating.has(dest))fail("Finish the current transfer first.");
        creating.set(dest,true);
        try{
          const stream=await folders.fromLibrary(files,b.parts);
          return metadata(await store(dest,"desktop",stream,null,1,1,"tree"));
        }finally{creating.delete(dest)}
      }
      case "openFile": return metadata(await laptopFile(target(id||b.peer),b.parts,b.page,true,b.air===true));
      case "openBatch": return metadata(await laptopBatch(target(id||b.peer),b.list,true,b.air===true));
      case "library": {
        const [tasks,notes,memories,jobs]=await Promise.allSettled([api("tasks"),api("notes",{action:"list"}),api("memories"),api("agent?summary=1")]);
        return {tasks:tasks.value,notes:notes.value?.notes?.filter(n=>/\.txt$/i.test(n.filename)),memories:memories.value,jobs:jobs.value?.jobs};
      }
      case "memory": {
        const content=short(b.text,2000);
        if(!content) fail("Enter something to remember.");
        await api("memories",{content,category:"context",source:"explicit"});
        return {ok:true};
      }
      case "note": {
        const text=short(b.text,40000);
        if(!text) fail("Write a note first.");
        await api("notes",{action:"create",content:text,title:short(b.title,64)||"Handoff "+Date.now()});
        return {ok:true};
      }
      case "finish": return api("tasks",{id:short(b.ref)},"PATCH");
      case "job": {
        const job=await api("agent?jobId="+encodeURIComponent(short(b.ref)));
        return {title:job.goal,status:job.status,steps:(job.steps||job.plan?.steps||[]).map(s=>({name:s.description||s.title||s.action||s.id,status:s.status})),question:job.checkpoint?.question};
      }
      case "resume": {
        if(!find(id,b.id)?.ref || find(id,b.id).ref!==b.ref || find(id,b.id).kind!=="job") fail("Reopen the mission first.");
        const job=await api("agent",{action:"resume",jobId:b.ref,pick:short(b.text,1500)});
        return {status:job.status};
      }
      case "player": {
        const [current,devices]=await Promise.allSettled([api("spotify",{action:"currentTrack"}),api("spotify",{action:"devices"})]);
        const track=current.value?.track;
        const local=!track?.item?await windows("media").catch(()=>null):null;
        return {playing:track?.is_playing, title:track?.item?.name||local?.title,artist:track?.item?.artists?.map(a=>a.name).join(", ")||local?.artist,seconds:track?.item?Math.floor(track.progress_ms/1000):local?.seconds,
          devices:(devices.value?.devices?.devices||[]).filter(d=>d.id&&!d.is_restricted).map(d=>({name:d.name,id:d.id,active:d.is_active,type:d.type}))};
      }
      case "media": {
        if(!["play-pause","next","prev"].includes(b.key)) fail("Unknown media control.");
        if(b.spotify) await api("spotify",{action:b.key==="prev"?"previous":b.key==="play-pause"?(b.pause?"pause":"play"):"next"});
        else ctx.input.sendMediaKey(b.key);
        return {ok:true};
      }
      case "alert": {
        if(id) fail("Send a phone alert through the inbox.");
        for(const d of phones()) if(peer(d.id).alerts) await content(d.id,"desktop",{kind:"alert",text:b.text,title:b.title});
        return {ok:true};
      }
      case "alerts": {
        peer(target(id||b.peer)).alerts=b.enabled===true;
        return {ok:true};
      }
      case "currentChat":
        if(id)fail("Share the conversation from the laptop.");
        return {messages:desktop.chat||[]};
      case "chat": {
        if(id) fail("Share the conversation from the laptop.");
        desktop.chat=b.messages;
        return {ok:true};
      }
      default: fail("Unknown action.");
    }
  });
  return {find,command};
}
module.exports={mount,link};
