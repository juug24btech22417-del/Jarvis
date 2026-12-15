// Permanent copies are deliberately separate from the expiring handoff cache.
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const {createReadStream,createWriteStream}=require("node:fs");
const {pipeline}=require("node:stream/promises");

const desktop = path.join(process.env.JARVIS_LIBRARY_ROOT || os.homedir(), "Desktop");
const inbox = path.join(desktop, "Jarvis files");

function safeName(value) {
  const name = path.win32.basename(String(value || ""))
    .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "") || "Jarvis file";
  const ext = path.extname(name).slice(0, 32);
  let stem = path.parse(name).name.slice(0, 148).replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:[. ]|$)/i.test(stem) ||
      /^(desktop\.ini|thumbs\.db|autorun\.inf)$/i.test(name)) stem = "_" + stem;
  return {stem, ext};
}

async function directory() {
  await fs.mkdir(inbox, {recursive:true});
  const stat = await fs.lstat(inbox);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid inbox");
  return inbox;
}

async function saveBatch(fields,beforePublish) {
  const staged=[],published=[];
  let start=fields.offset;
  try {
    await directory();
    for(const part of fields.batch){
      const stage=path.join(os.tmpdir(),"jarvis-incoming-"+randomUUID()+".part");
      staged.push({stage,name:part.name});
      if(!part.size)await fs.writeFile(stage,"",{flag:"wx"});
      else await pipeline(createReadStream(fields.file,{start,end:start+part.size-1}),createWriteStream(stage,{flags:"wx"}));
      if((await fs.stat(stage)).size!==part.size)throw Error("Incomplete file");
      start+=part.size;
    }
    await beforePublish();
    await directory();
    for(const {stage,name} of staged)published.push(await publish(stage,name));
    return published;
  }catch{
    // Only remove our own links if another name couldn't be published.
    for(const [i,name] of published.entries()){
      try{
        const file=path.join(inbox,name);
        const [a,b]=await Promise.all([fs.stat(file,{bigint:true}),fs.stat(staged[i].stage,{bigint:true})]);
        if(a.dev===b.dev&&a.ino===b.ino)await fs.unlink(file);
      }catch{}
    }
    throw Error("Couldn’t save the batch. Check free space and access to Desktop → Jarvis files.");
  }finally{await Promise.all(staged.map(({stage})=>fs.unlink(stage).catch(()=>{})))}
}
async function saveFolder(fields,beforePublish){
  await directory();
  const temporary=await fs.mkdtemp(path.join(desktop,".jarvis-receiving-"));
  let published=false;
  try{
    let start=fields.offset;
    for(const entry of fields.tree.slice(1)){
      const dest=path.join(temporary,...entry.name.split("/").slice(1));
      if(!dest.startsWith(temporary+path.sep))throw Error("Invalid path.");
      if(entry.dir)await fs.mkdir(dest);
      else if(!entry.size)await fs.writeFile(dest,"",{flag:"wx"});
      else{
        await pipeline(createReadStream(fields.file,{start,end:start+entry.size-1}),createWriteStream(dest,{flags:"wx"}));
        if((await fs.stat(dest)).size!==entry.size)throw Error("Incomplete folder");
      }
      start+=entry.size;
    }
    await beforePublish();
    await directory();
    for(let i=0;i<10000;i++){
      const name=fields.title+(i?" ("+i+")":"");
      const dest=path.join(inbox,name);
      try{await fs.lstat(dest);continue}catch(e){if(e.code!=="ENOENT")throw e}
      try{
        await fs.rename(temporary,dest);
        published=true;
        return name;
      }catch(e){if(!["EEXIST","ENOTEMPTY"].includes(e.code))throw e}
    }
    throw Error("No free folder name");
  }catch{
    throw Error("Couldn’t save the folder. Check free space and Desktop → Jarvis files permissions, or shorten long paths.");
  }finally{
    if(!published&&path.dirname(temporary)===desktop&&path.basename(temporary).startsWith(".jarvis-receiving-"))
      await fs.rm(temporary,{recursive:true,force:true}).catch(()=>{});
  }
}
async function save(fields,beforePublish) {
  if(fields.kind==="folder")return saveFolder(fields,beforePublish);
  if(fields.kind==="batch")return saveBatch(fields,beforePublish);
  // Publish only after writing all bytes. link() cannot replace an existing
  // entry, even if two phones finish uploading the same name simultaneously.
  const stage = path.join(os.tmpdir(), "jarvis-incoming-" + randomUUID() + ".part");
  let staged = false;
  try {
    await directory();
    let name = fields.title;
    if (fields.file) {
      await fs.copyFile(fields.file, stage, constants.COPYFILE_EXCL);
    } else {
      const labels = {note:"Note", link:"Link", chat:"Conversation", clip:"Clipboard", task:"Task", job:"Mission"};
      const stamp = new Date().toISOString().slice(0,19).replace(/[T:]/g,"-");
      name = labels[fields.kind] + " " + stamp + ".txt";
      const text = fields.kind === "chat" ? fields.messages.map(m =>
        (m.role === "user" ? "You" : "Jarvis") + "\r\n" + m.content).join("\r\n\r\n")
        : ["task","job"].includes(fields.kind) ? fields.title + "\r\n\r\n" + fields.text : fields.text;
      await fs.writeFile(stage, text, {flag:"wx"});
    }
    staged = true;
    await beforePublish?.();
    await directory();
    return await publish(stage,name);
  } catch {
    throw new Error("Couldn’t save to Desktop → Jarvis files. Check free space and folder permissions on your laptop, then resend.");
  } finally {
    if (staged) await fs.unlink(stage).catch(()=>{});
  }
}
async function publish(stage,name){
    const {stem, ext} = safeName(name);
    for (let i=0; i<10000; i++) {
      const savedAs = stem + (i ? " (" + i + ")" : "") + ext;
      try {
        const dest=path.join(inbox,savedAs);
        try { await fs.link(stage,dest); }
        catch(e){if(e.code!=="EXDEV")throw e;await fs.copyFile(stage,dest,constants.COPYFILE_EXCL)}
        return savedAs;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
    throw new Error("No unused name");
}

function open(item){
  if(process.env.JARVIS_NO_HANDOFF_WINDOW||process.platform!=="win32")return;
  const link=item.kind==="link" && /^https?:\/\//i.test(item.text);
  if(item.kind!=="folder"&&item.kind!=="batch"&&!link&&!/\.(?:pdf|png|jpe?g|gif|webp|heic|bmp|mp[34]|mov|mkv|webm|wav|m4a|txt|docx|xlsx|pptx)$/i.test(item.savedAs))return;
  const target=item.kind==="batch"?inbox:link?item.text:path.join(inbox,item.savedAs);
  const koffi=require("koffi");
  const shell=koffi.load("shell32.dll");
  const launch=shell.func("intptr_t __stdcall ShellExecuteW(void*, str16, str16, str16, str16, int)");
  if(Number(launch(null,"open",target,null,null,1))<=32)throw Error("Choose an app in Windows to open this file.");
}
module.exports = {save, directory,open};
