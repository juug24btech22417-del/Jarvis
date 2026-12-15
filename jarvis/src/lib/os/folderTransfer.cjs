// A single length-prefixed tree followed by file bytes in depth-first order.
// No paths supplied by a peer are interpreted as absolute paths or links.
const fs=require("node:fs");
const path=require("node:path");
const {Readable}=require("node:stream");
const maxHeader=1024*1024,maxEntries=4096;
function validate(entries){
  if(!Array.isArray(entries)||!entries.length||entries.length>maxEntries)
    throw Error("Choose a folder with up to 4,096 files and directories.");
  const seen=new Set(),dirs=new Set();
  let total=0;
  for(const entry of entries){
    if(!entry||typeof entry.name!=="string"||typeof entry.dir!=="boolean"||
        !Number.isSafeInteger(entry.size)||entry.size<0||entry.size>268435456||entry.dir&&entry.size)
      throw Error("Invalid folder entry. Each file must be under 256 MB.");
    const parts=entry.name.split("/");
    if(parts.length>40||entry.name.length>800)throw Error("Shorten the paths or select a smaller subfolder.");
    for(const name of parts){
      if(!name||name.trim()!==name||/[. ]$|[\\:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name)||
          Buffer.byteLength(name)>240||/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:[. ]|$)|^(?:desktop\.ini|autorun\.inf)$/i.test(name))
        throw Error("A name in this folder is unsafe or unsupported on Windows. Rename it and try again.");
    }
    const key=entry.name.normalize("NFC").toUpperCase();
    if(seen.has(key))throw Error("Two paths have the same name on Windows. Rename one of them and retry.");
    if(!seen.size?(!entry.dir||parts.length!==1):!dirs.has(parts.slice(0,-1).join("/")))
      throw Error("Missing parent directory. Select the original folder and retry.");
    seen.add(key);
    if(entry.dir)dirs.add(entry.name);
    total+=entry.size;
  }
  const bytes=Buffer.from(JSON.stringify(entries.map(({name,dir,size})=>({name,dir,size}))));
  if(bytes.length>maxHeader||total+bytes.length+4>536870912)throw Error("Folder exceeds 512 MB or has too many long paths. Choose a subfolder.");
  return {bytes,total,files:seen.size-dirs.size,dirs:dirs.size};
}
async function read(file,size){
  const fd=await fs.promises.open(file,"r");
  try{
    const prefix=Buffer.alloc(4);
    await fd.read(prefix,0,4,0);
    const length=prefix.readUInt32BE();
    if(!length||length>maxHeader||length+4>size)throw Error("Incomplete folder header. Select the folder again.");
    const raw=Buffer.alloc(length);
    if((await fd.read(raw,0,length,4)).bytesRead!==length)throw Error("Incomplete directory. Please retry.");
    let entries;
    try{entries=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw))}catch{throw Error("Cannot read the folder listing. Select the folder again.")}
    const {total,files,dirs}=validate(entries);
    if(total+length+4!==size)throw Error("Folder contents changed during transfer. Select the folder again.");
    return {kind:"folder",title:entries[0].name,files,dirs,tree:entries,offset:length+4,size,file};
  }finally{await fd.close()}
}
async function fromLibrary(library,parts){
  if(!Array.isArray(parts)||!parts.length)throw Error("Open a shared folder first.");
  const entries=[];
  let total=0;
  async function visit(p,name){
    if(entries.length>=maxEntries)throw Error("Choose up to 4,096 files and directories.");
    const {file,stat}=await library.resolve(p);
    const dir=stat.isDirectory();
    if(!dir&&(stat.size>268435456||(total+=stat.size)>536870912))throw Error("Choose up to 512 MB with individual files under 256 MB.");
    entries.push({name,dir,size:dir?0:stat.size,parts:p});
    if(dir){
      const names=await fs.promises.readdir(file);
      for(const child of names)await visit([...p,child],name+"/"+child);
    }
  }
  await visit(parts,parts.at(-1));
  const {bytes}=validate(entries);
  const prefix=Buffer.alloc(4);prefix.writeUInt32BE(bytes.length);
  return Readable.from((async function*(){
    yield prefix;yield bytes;
    for(const e of entries){
      if(e.dir)continue;
      const {file,stat}=await library.resolve(e.parts);
      if(!stat.isFile()||stat.size!==e.size)throw Error("File changed. Select the folder again.");
      let n=0;
      for await(const chunk of fs.createReadStream(file)){n+=chunk.length;if(n>e.size)throw Error("File changed.");yield chunk}
      if(n!==e.size)throw Error("File changed.");
    }
  })(),{objectMode:false});
}
// A browser may lack a writable directory API. In that case generate a
// portable ZIP from the validated manifest, never unpack a supplied archive.
async function zip(item,res){
  const Zip=require("zip-stream");
  const output=new Zip({store:true});
  res.attachment(item.title+".zip").type("application/zip");
  res.once("close",()=>output.destroy());
  output.on("error",()=>res.destroy());
  output.pipe(res);
  let start=item.offset;
  for(const entry of item.tree){
    if(output.destroyed)return;
    const data=entry.size?fs.createReadStream(item.file,{start,end:start+entry.size-1}):Buffer.alloc(0);
    start+=entry.size;
    await new Promise((ok,fail)=>{
      if(entry.size)data.on("error",fail);
      output.entry(data,{name:entry.name+(entry.dir?"/":""),type:entry.dir?"directory":"file",store:true},e=>e?fail(e):ok());
    });
  }
  output.finalize();
}
module.exports={validate,read,fromLibrary,zip};
