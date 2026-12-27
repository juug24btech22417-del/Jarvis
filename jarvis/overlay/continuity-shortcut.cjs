// Warm the local window once. It never accesses a camera until explicitly enabled.
const {app,BrowserWindow,globalShortcut,dialog,session,shell,ipcMain,screen} = require("electron");
const path = require("node:path");
const parent = Number(process.argv.at(-2));
const port = Number(process.argv.at(-1));
if (!Number.isInteger(parent) || parent <= 0 || !Number.isInteger(port) || port < 1 || port > 65535) app.exit(1);
const {createHandler,origin}=require("./continuity-panel.cjs");
const getForegroundWindow=require("koffi").load("user32.dll").func("uintptr_t __stdcall GetForegroundWindow()");
const url=origin+"/panel.html";
const shortcut = "Alt+Shift+J";
app.setPath("userData",path.join(app.getPath("appData"),"Jarvis Continuity"));
let win,quitting=false,loaded=false,original,foregroundTarget=0;
function ownHandle(){
  if(!win||win.isDestroyed())return 0;
  const bytes=win.getNativeWindowHandle();
  return Number(bytes.length>=8?bytes.readBigUInt64LE(0):bytes.readUInt32LE(0));
}
function mini(on){
  if(!win||win.isDestroyed()||!!original===on)return;
  if(on){
    const area=screen.getDisplayMatching(win.getBounds()).workArea;
    original=win.getBounds();
    win.setMinimumSize(300,300);
    win.setBounds({width:340,height:368,x:area.x+area.width-360,y:area.y+20});
    win.setAlwaysOnTop(true);
  }else{
    win.setAlwaysOnTop(false);
    win.setMinimumSize(380,520);
    win.setBounds(original);
    original=null;
  }
}
ipcMain.on("continuity:mini",(event,on)=>{
  if(event.sender===win?.webContents && event.senderFrame===win.webContents.mainFrame)mini(on===true);
});
ipcMain.handle("continuity:foreground-target",event=>{
  if(event.sender!==win?.webContents||event.senderFrame!==win.webContents.mainFrame)return 0;
  const foreground=Number(getForegroundWindow());
  // Resolve at the instant of the gesture. The saved handle is only a fallback
  // while the Continuity window itself owns focus.
  return foreground&&foreground!==ownHandle()?foreground:foregroundTarget;
});
let lastPress = 0;
function show(){
  const foreground=Number(getForegroundWindow());
  if(foreground&&foreground!==ownHandle())foregroundTarget=foreground;
  const now=Date.now();
  if(now-lastPress<350)return;
  lastPress=now;
  if(!win||win.isDestroyed())create();
  const present=win.isMinimized()||!win.isVisible();
  if(win.isMinimized())win.restore();
  win.show();
  win.focus();
  win.moveTop();
  if(loaded)win.webContents.send("continuity:target",foregroundTarget);
  if(present&&loaded)void win.webContents.executeJavaScript('window.dispatchEvent(new Event("jarvis:present"))');
}
function create(){
  loaded=false;
  const panel=win=new BrowserWindow({
    show:false,paintWhenInitiallyHidden:false,
    width:650,height:870,minWidth:380,minHeight:520,autoHideMenuBar:true,
    title:"Jarvis Continuity",backgroundColor:"#0b0c10",
    webPreferences:{preload:path.join(__dirname,"panel-preload.cjs"),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}
  });
  panel.on("page-title-updated",e=>e.preventDefault());
  panel.on("hide",()=>panel.webContents.send("continuity:hide"));
  panel.on("close",e=>{
    if(!quitting){e.preventDefault();panel.hide();mini(false)}
  });
  panel.webContents.on("render-process-gone",()=>{if(!panel.isDestroyed())panel.destroy()});
  panel.on("closed",()=>{if(win===panel){win=null;original=null}});
  panel.webContents.on("will-navigate",(e,target)=>{if(target!==url)e.preventDefault()});
  panel.webContents.setWindowOpenHandler(({url:target})=>{
    const transfer=/^http:\/\/127\.0\.0\.1\/restore\/([a-f0-9-]{36})$/.exec(target);
    if(transfer)void shell.openExternal("http://127.0.0.1:"+port+"/continuity#resume="+transfer[1]);
    else if(/^https?:\/\//i.test(target))void shell.openExternal(target);
    return {action:"deny"};
  });
  panel.loadURL(url).then(()=>{
    if(panel.isDestroyed())return;
    loaded=true;
    if(panel.isVisible()){
      panel.webContents.send("continuity:target",foregroundTarget);
      void panel.webContents.executeJavaScript('window.dispatchEvent(new Event("jarvis:present"))');
    }
  }).catch(()=>{
    if(panel.isDestroyed())return;
    dialog.showErrorBox("Continuity couldn't open","Check that Jarvis is running, then press Alt+Shift+J again.");
    panel.destroy();
  });
}
app.on("window-all-closed",()=>{});
app.on("before-quit",()=>{quitting=true});
app.whenReady().then(()=>{
  session.defaultSession.protocol.handle("http",createHandler(Number(process.env.JARVIS_REMOTE_PORT)||3311));
  session.defaultSession.setPermissionRequestHandler((wc,permission,callback,details)=>{
    if(wc!==win?.webContents||wc.getURL()!==url||permission!=="media"||
        details.mediaTypes?.length!==1||details.mediaTypes[0]!=="video")return callback(false);
    dialog.showMessageBox(win,{message:"Allow Jarvis to use your webcam for hand tracking?",
      buttons:["Allow","Cancel"],cancelId:1,defaultId:1}).then(({response})=>callback(response===0));
  });
  function register(attempt=0){
    if(globalShortcut.register(shortcut,show)){
      create();
      try{
        require("./spatial.cjs")(origin,Number(process.env.JARVIS_REMOTE_PORT)||3311,view=>{
          show();
          if(loaded)win.webContents.send("continuity:open",view);
          else win.webContents.once("did-finish-load",()=>win?.webContents.send("continuity:open",view));
        });
      }catch(err){console.warn("[Continuity] Edge unavailable",err.message)}
      return;
    }
    if(attempt<4){setTimeout(()=>register(attempt+1),650);return}
    console.error("[Continuity] Alt+Shift+J is already in use. The dashboard shortcut is still available.");
    app.quit();
  }
  register();
  // Release the accelerator across a dev-server restart, including forced exits.
  setInterval(()=>{try{process.kill(parent,0)}catch{app.quit()}},1500);
});
app.on("will-quit",()=>globalShortcut.unregisterAll());
