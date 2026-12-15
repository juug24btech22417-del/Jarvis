const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("jarvisPanel",{
  onOpen:fn=>{ipcRenderer.on("continuity:open",(_,view)=>fn(view))},
  onHide:fn=>{ipcRenderer.on("continuity:hide",()=>fn())},
  compactView:value=>ipcRenderer.send("continuity:mini",value===true)
});
