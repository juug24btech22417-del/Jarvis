const {ipcRenderer,contextBridge}=require("electron");
contextBridge.exposeInMainWorld("spatial",{
  onOpen:cb=>ipcRenderer.on("spatial:open",(_,info)=>cb(info)),
  hold:value=>ipcRenderer.send("spatial:hold",value===true)
});
