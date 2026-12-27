const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("jarvisPanel",{
  onOpen:fn=>{ipcRenderer.on("continuity:open",(_,view)=>fn(view))},
  onTarget:fn=>{ipcRenderer.on("continuity:target",(_,handle)=>fn(handle))},
  onHide:fn=>{ipcRenderer.on("continuity:hide",()=>fn())},
  foregroundTarget:()=>ipcRenderer.invoke("continuity:foreground-target"),
  compactView:value=>ipcRenderer.send("continuity:mini",value===true)
});
