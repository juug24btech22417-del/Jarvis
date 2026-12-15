// A transient, non-interactive window for arrivals outside the dashboard.
const {app,BrowserWindow,screen}=require("electron");
const path=require("node:path");
let win;
app.whenReady().then(async()=>{
  const [from,at,kind,air,spatial]=process.argv.slice(-5);
  const bounds=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
  win=new BrowserWindow({...bounds,transparent:true,frame:false,show:false,focusable:false,skipTaskbar:true,
    alwaysOnTop:true,hasShadow:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true,"screen-saver");
  await win.loadFile(path.join(__dirname,"handoff.html"),{query:{from,at,kind,air,spatial}});
  win.showInactive();
  setTimeout(()=>app.quit(),Math.max(100,Number(at)-Date.now()+3200));
}).catch(()=>app.quit());
setTimeout(()=>app.quit(),9000);
