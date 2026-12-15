const title=document.querySelector("b"),note=document.querySelector("span"),meter=document.querySelector("progress");
let peer,busy=false;
window.spatial.onOpen(info=>{
  if(busy)return;
  peer=info;document.body.className=info.side;title.textContent=info.name;note.textContent="Drop files or folders";meter.hidden=true;
  if(!matchMedia("(prefers-reduced-motion: reduce)").matches)document.querySelector("section").animate([
    {transform:"translateX("+(info.side==="right"?100:-100)+"%) scale(.6)"},{transform:"none"}
  ],{duration:360,easing:"cubic-bezier(.17,1.25,.3,1)"});
});
window.ondragover=e=>{
  e.preventDefault();const ok=!busy&&e.dataTransfer.types.includes("Files");
  e.dataTransfer.dropEffect=ok?"copy":"none";
  document.body.classList.toggle("over",ok);
};
window.ondragleave=()=>document.body.classList.remove("over");
window.ondrop=async e=>{
  e.preventDefault();document.body.classList.remove("over");
  if(busy||!peer)return;
  busy=true;window.spatial.hold(true);
  try{
    note.textContent="Preparing…";
    const files=await window.JarvisFolders.drop(e.dataTransfer);
    if(!files.length)throw Error("Choose files or a folder.");
    const tree=files[0].folder;
    if(files.length>35||files.some(f=>!f.folder&&f.size>268435456))throw Error("Use up to 35 files, 256 MB each.");
    const dest=peer;
    const state=await fetch("/api/continuity/sync?island=1",{signal:AbortSignal.timeout(3000)}).then(r=>r.json());
    if(state.side!==dest.side||!state.devices?.some(d=>d.online&&d.id===dest.id))throw Error("Reconnect phone and retry.");
    const group=files.length>1;
    let bytes=tree?files[0].blob:files[0];
    if(group){
      const headers=new TextEncoder().encode(JSON.stringify(files.map(f=>({name:f.name,size:f.size}))));
      const prefix=new DataView(new ArrayBuffer(4));prefix.setUint32(0,headers.length);
      bytes=new Blob([prefix,headers,...files]);
      if(bytes.size>536870912)throw Error("Keep groups under 512 MB.");
    }
    title.textContent="Sending";meter.hidden=false;meter.value=0;
    await new Promise((resolve,reject)=>{
      const x=new XMLHttpRequest();
      x.open("POST","/api/continuity/file?spatial=1&peer="+encodeURIComponent(dest.id)+(tree?"&tree=1":group?"&bundle=1":"&name="+encodeURIComponent(files[0].name)));
      x.setRequestHeader("Content-Type","application/octet-stream");x.responseType="json";x.timeout=180000;
      x.upload.onprogress=e=>{if(e.lengthComputable)meter.value=e.loaded/e.total};
      x.ontimeout=x.onerror=()=>reject(Error("Check the connection and retry."));
      x.onload=()=>x.status===200?resolve():reject(Error(x.response?.error||"Open Continuity and try again."));
      x.send(bytes);
    });
    title.textContent="Sent to "+dest.name;
    note.textContent=tree?"Folder · "+files[0].count+" files":group?files.length+" files":"One file";
  }catch(err){title.textContent="Drop failed";note.textContent=err.message}
  finally{meter.hidden=true;busy=false;window.spatial.hold(false)}
};
