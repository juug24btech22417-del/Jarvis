const {BrowserWindow,screen,ipcMain}=require("electron");
const path=require("node:path");

// Warm, focus-free drop destination. Never cover a normal click or reserve
// pixels along the display when no drag is taking place.
module.exports=function spatial(origin,port,open){
  const down=process.platform==="win32"?
    require("koffi").load("user32.dll").func("short __stdcall GetAsyncKeyState(int)"):null;
  const edge=new BrowserWindow({show:false,frame:false,transparent:true,focusable:false,
    resizable:false,width:164,height:244,skipTaskbar:true,hasShadow:false,alwaysOnTop:true,
    webPreferences:{preload:path.join(__dirname,"edge-preload.cjs"),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  edge.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  edge.webContents.on("will-navigate",e=>e.preventDefault());
  edge.setAlwaysOnTop(true,"screen-saver");
  let loaded=false,until=0,last=0,pinned=false,side,device,showing=false,activeSide,lastOpen="";
  edge.loadURL(origin+"/edge.html").then(()=>{loaded=true}).catch(()=>{});
  async function update(){
    try{
      const r=await fetch("http://127.0.0.1:"+port+"/api/continuity/sync?island=1",{signal:AbortSignal.timeout(1800)});
      const data=await r.json();
      if(data.request&&data.request.id!==lastOpen){
        lastOpen=data.request.id;open(data.request.view);
      }
      const online=data.devices.filter(d=>d.online);
      device=online.length===1?online[0]:null;
      side=data.side;last=Date.now();
    }catch{device=null}
    if(!edge.isDestroyed())setTimeout(update,950);
  }
  update();
  ipcMain.on("spatial:hold",(e,busy)=>{
    if(edge.isDestroyed()||e.sender!==edge.webContents)return;
    pinned=busy===true;until=Date.now()+(pinned?0:2900);
  });
  const timer=setInterval(()=>{
    if(!loaded||edge.isDestroyed()||!down||pinned)return;
    const now=Date.now();
    const pressed=(down(1)&0x8000)!==0;
    if(pressed&&device&&now-last<4000&&side!=="off"){
      const p=screen.getCursorScreenPoint(),display=screen.getDisplayNearestPoint(p),b=display.bounds;
      const left=p.x-b.x,right=b.x+b.width-1-p.x;
      const nearest=left<=right?"left":"right",distance=Math.min(left,right);
      const hit=showing?nearest===activeSide&&distance<180:distance<40;
      if(p.y>=b.y&&p.y<b.y+b.height&&hit){
        if(!showing){
          showing=true;activeSide=nearest;
          edge.setBounds({width:164,height:244,x:activeSide==="left"?b.x:b.x+b.width-164,
            y:Math.max(b.y,Math.min(b.y+b.height-244,p.y-122))});
          edge.webContents.send("spatial:open",{id:device.id,name:device.name,side:activeSide});
          edge.showInactive();
        }
        until=now+380;
      }
    }
    if(showing&&until<now){edge.hide();showing=false;activeSide=undefined}
  },32);
  edge.once("closed",()=>clearInterval(timer));
  return edge;
};
