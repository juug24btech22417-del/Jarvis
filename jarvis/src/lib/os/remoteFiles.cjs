// Read-only, rooted Windows libraries. Never interpret a transcript as a
// filesystem path. Reject hidden entries and symlinks at every level.
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const folders=["Downloads","Documents","Desktop","Pictures","Music","Videos","OneDrive"];
const blocked=/^(?:\.|~\$|node_modules$|AppData$|Local Settings$|desktop\.ini$|thumbs\.db$|credentials(?:\.|$)|id_(?:rsa|ed25519)|secrets?(?:\.|$))|\.(?:pem|key|pfx|kdbx|crdownload|partial|part|tmp|lnk|url)$/i;
function check(name){
  if(typeof name!=="string"||!name||blocked.test(name)||/[/\\:\x00-\x1f*?"<>|]|[. ]$/.test(name))
    throw Error("Choose a visible file or folder in a shared library.");
}
function create(root=os.homedir()){
  async function resolve(parts){
    if(!Array.isArray(parts)||!folders.includes(parts[0])||parts.length>40)throw Error("Choose one of the shared folders.");
    let file=root,stat;
    for(const part of parts){
      check(part);
      file=path.join(file,part);
      stat=await fs.promises.lstat(file).catch(()=>null);
      if(!stat||stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory()))throw Error("That file moved, is a shortcut or is unavailable. Refresh the folder.");
    }
    const real=await fs.promises.realpath(file);
    if(path.relative(path.resolve(root,parts[0]),real).startsWith(".."))throw Error("Choose a file inside this library.");
    return {file,stat};
  }
  async function list(parts=[],query="",offset=0,options={}){
    if(!Array.isArray(parts))throw Error("Invalid folder.");
    const todo=parts.length?[parts]:folders.map(f=>[f]);
    let search=String(query||"").toLowerCase().trim();
    const size=search.match(/\b(?:over|larger than|bigger than|above|>)\s*(\d+(?:\.\d+)?)\s*(kb|mb|gb)\b/);
    const min=size?Number(size[1])*1024**({kb:1,mb:2,gb:3}[size[2]]):0;
    const date=search.match(/\b(today|yesterday|last week|last (?:sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b/);
    const when=new Date();when.setHours(0,0,0,0);
    const day=["sunday","monday","tuesday","wednesday","thursday","friday","saturday"].indexOf(date?.[0].split(" ")[1]);
    const days=day>=0?((when.getDay()-day+7)%7||7):date?.[0]==="yesterday"?1:date?.[0]==="last week"?7:0;
    const start=when.getTime()-days*86400000;
    const kind=options.kind;
    const type=({content:/\.(pdf|txt|md)$/i,photo:/\.(jpg|png|jpeg|webp|gif|heic)$/i,video:/\.(mov|mp4|mkv|webm)$/i,pdf:/\.pdf$/i,docs:/\.(docx?|xlsx?|pptx?|txt|pdf|md|csv)$/i})[kind];
    const sort=options.sort;
    if(date)search=search.replace(date[0],"");
    if(size)search=search.replace(size[0],"");
    const terms=kind==="content"?[]:search.replace(/\b(files?|from|on|my|all|the|that|i|took|downloaded)\b/g," ").split(/[\s._-]+/).filter(Boolean);
    const deep=!!(terms.length||date||min||type);
    const entries=[];
    let scanned=0;
    if(!parts.length&&!deep){
      for(const f of folders)if(await resolve([f]).catch(()=>null))entries.push({name:f,dir:true,parts:[f]});
      return {entries};
    }
    while(todo.length && scanned<12000 && entries.length<2000){
      const current=todo.shift();
      const found=await resolve(current).catch(()=>null);
      if(!found?.stat.isDirectory()){
        if(parts.length===current.length && parts.length)throw Error("This folder is unavailable. Choose another folder.");
        continue;
      }
      const files=await fs.promises.readdir(found.file,{withFileTypes:true}).catch(()=>[]);
      scanned+=files.length;
      for(const f of files){
        if(blocked.test(f.name)||f.isSymbolicLink()||(!f.isDirectory()&&!f.isFile()))continue;
        const sub=current.concat(f.name);
        if(deep && f.isDirectory() && sub.length<=6)todo.push(sub);
        if((min||date||type)&&f.isDirectory())continue;
        if(type instanceof RegExp&&!type.test(f.name))continue;
        if(!terms.every(term=>term==="pdf"?/\.pdf$/i.test(f.name):f.name.toLowerCase().includes(term)))continue;
        entries.push({name:f.name,dir:f.isDirectory(),parts:sub});
      }
    }
    if(min||date||sort==="size"||sort==="newest"){
      for(let i=0;i<entries.length;i+=48)await Promise.all(entries.slice(i,i+48).map(async e=>{
        const s=await fs.promises.lstat(path.join(root,...e.parts)).catch(()=>null);
        if(s&&!s.isSymbolicLink()){e.at=s.mtimeMs;e.size=s.size}
      }));
      for(let i=entries.length-1;i>=0;i--){
        const e=entries[i];
        if(!e.at||e.size<min||date&&(e.at<start||e.at>=start+(days===7&&day<0?7:1)*86400000))entries.splice(i,1);
      }
    }
    entries.sort((a,b)=>(sort==="newest"?b.at-a.at:sort==="size"?b.size-a.size:0)||Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name,undefined,{numeric:true}));
    offset=Math.max(0,Math.floor(+offset||0));
    const result=entries.slice(offset,offset+80);
    await Promise.all(result.map(async e=>{
      const info=await resolve(e.parts).catch(()=>null);
      if(info){e.at=info.stat.mtimeMs;if(!e.dir)e.size=info.stat.size}
    }));
    if(kind==="content"&&search){
      const scan=await new Promise((ok,fail)=>{
        const worker=require("node:child_process").execFile(process.execPath,[path.join(process.cwd(),"scripts","searchDocuments.mjs")],{windowsHide:true,timeout:20000,env:{...process.env,JARVIS_LIBRARY_ROOT:root}},(err,out)=>{
          try{if(err)throw err;ok(JSON.parse(out))}catch{fail(Error("Search took too long. Choose a smaller folder and retry."))}
        });
        worker.stdin.on("error",()=>{});
        worker.stdin.end(JSON.stringify({entries:result,query:search}));
      });
      return {...scan,limited:scan.limited||todo.length>0,more:entries.length>offset+80};
    }
    return {entries:result,more:entries.length>offset+80,limited:todo.length>0};
  }
  async function newest(type="pdf",folder="Downloads",query=""){
    const {file}=await resolve([folder]);
    const entries=await fs.promises.readdir(file,{withFileTypes:true});
    const filters={pdf:/\.pdf$/i,photo:/\.(jpg|jpeg|webp|png|gif)$/i,document:/\.(pdf|docx?|txt|xlsx?|pptx?)$/i,
      file:/\.(pdf|txt|zip|docx?|xlsx?|pptx?|csv|jpg|jpeg|webp|png|gif|mp[34]|m4a|wav|mkv|webm|epub)$/i};
    const words=query.toLowerCase().split(/\s+/).filter(Boolean);
    const choices=entries.filter(f=>f.isFile()&&!blocked.test(f.name)&&(filters[type]||filters.file).test(f.name)
      && words.every(term=>f.name.toLowerCase().includes(term)));
    let best=null,at=0;
    for(let i=0;i<choices.length;i+=40)await Promise.all(choices.slice(i,i+40).map(async e=>{
      const parts=[folder,e.name],s=await fs.promises.lstat(path.join(file,e.name)).catch(()=>null);
      if(!s?.isFile()||s.isSymbolicLink())return;
      const time=folder==="Downloads"?Math.max(s.birthtimeMs,s.mtimeMs):s.mtimeMs;
      if(time>at){at=time;best=parts}
    }));
    if(!best)throw Error("No matching file in "+folder+". Open Files to browse the other folders.");
    return best;
  }
  // Viewer titles are literal filenames, never natural-language queries.
  // Check the same visible library tree in bounded groups. A partial search
  // or a second match cannot identify the user's file.
  async function uniqueFile(name){
    check(name);
    const exact=name.toLowerCase(), stemOnly=!path.extname(name), todo=folders.map(f=>[f]);
    let match,scanned=0;
    while(todo.length){
      if(scanned>120000)return null;
      const batch=todo.splice(0,12);
      const lists=await Promise.all(batch.map(async parts=>{
        const found=await resolve(parts).catch(()=>null);
        return found?.stat.isDirectory()?fs.promises.readdir(found.file,{withFileTypes:true}).catch(()=>[]):[];
      }));
      for(const [i,entries] of lists.entries()){
        scanned+=entries.length;
        for(const f of entries){
          if(blocked.test(f.name)||f.isSymbolicLink())continue;
          if(f.isDirectory()&&batch[i].length<6)todo.push(batch[i].concat(f.name));
          if(f.isFile()&&(f.name.toLowerCase()===exact ||
              (stemOnly&&path.parse(f.name).name.toLowerCase()===exact))){
            if(match)return null;
            match=batch[i].concat(f.name);
          }
        }
      }
    }
    return match;
  }
  return {resolve,list,newest,uniqueFile};
}
function intent(raw){
  const s=raw.toLowerCase().replace(/\bp[\s.]*d[\s.]*f\b/g,"pdf").replace(/[?!.,]+$/,"").replace(/\s+/g," ");
  if(!/\b(open|show|read|continue|view|look|browse|get|send|grab|pull|bring|find|fetch|give|download|share|see|pick|want|need|where|access|display|load|pass|hand|search|locate|can i have)\b/.test(s))return null;
  const folder=folders.find(f=>new RegExp("\\b"+f.toLowerCase()+"\\b").test(s));
  const pdf=/\bpdf\b/.test(s);
  const kind=pdf?"pdf":/\b(photo|picture|image)\b/.test(s)?"photo":/\bdocument\b/.test(s)?"document":"file";
  const newest=/\b(latest|newest|last|most recent|recently|just|recent|newly|a moment ago)\b/.test(s);
  const page=Number(s.match(/\bpage\s+(\d+)\b/)?.[1]||1);
  const inside=s.match(/\b(?:pdf|file|document)s?\s+(?:containing|about|mentioning|that contains|which contains)\s+(.+?)(?: on my phone)?$/);
  if(inside)return {folder,query:inside[1],kind:"content"};
  if(/\b(files?|screenshot|photo|picture|pdf|presentation|video)s?\b/.test(s)&&/\b(yesterday|today|last (?:week|\w+day)|larger than|bigger than|over \d)/.test(s)){
    const query=s.replace(/\b(?:show|find|open|please|me|my|that|the|i|took|worked|on|can|you|could|files?|photos?|pictures?|videos?|pdfs?|presentations?|jarvis)\b/g," ").replace(/\s+/g," ").trim();
    return {folder,query:(/presentation/.test(s)?"ppt ":"")+query,kind:pdf?"pdf":/photo|picture/.test(s)?"photo":/video/.test(s)?"video":""};
  }
  if(newest && (kind!=="file"||/\b(files?|downloads?|downloaded)\b/.test(s))){
    const subject=s.match(/\b(?:latest|newest|last|most recent|recently|recent|newly)\s+([\p{L}\d _-]+?)\s+(?:pdf|document|photo|file)\b/u)?.[1];
    const query=subject?.replace(/\b(downloaded|saved|received|download|downloads|the|my|one|a|that|was|i|have|got|in|from|laptop|on|to|computer|pc)\b/g," ").trim();
    return {newest:true,kind,folder:folder||"Downloads",page,query};
  }
  if(/\b(?:remote )?file explorer\b|\b(?:browse|show|open|see|access) (?:me )?(?:my |the )?(?:laptop |pc |computer )?files\b/.test(s))return {folder};
  if(!pdf && !folder && !/\bfile (?:named|called)\b/.test(s))return null;
  if(!pdf && folder && !/\b(files|folder|browse|downloads|documents|pictures|videos)\b/.test(s))return null;
  const named=s.match(/(?:named|called|titled)\s+(.+?)(?:\s+(?:from|in|on|at|to)\s+|$)/)?.[1];
  const query=(named||s).replace(/\bpage \d+\b/g,"").replace(/\b(please|can|could|will|would|you|let|want|need|read|browse|continue|open|show|bring|find|get|grab|search|fetch|give|send|locate|see|pull|up|where|is|access|display|load|me|i|my|us|the|a|an|this|that|for|pdf|on|in|from|of|to|and|it|here|laptop|pc|computer|phone|mobile|device|downloaded|downloads|documents|desktop|pictures|files?|folder|called|named|titled|view|jarvis)\b/g," ").replace(/[^\p{L}\d]+/gu," ").trim();
  if(!query && pdf && /\b(?:this|current)\b/.test(s))return null;
  return {folder,query:[query,pdf?"pdf":""].filter(Boolean).join(" "),page};
}
module.exports={create,intent,folders,blocked};
