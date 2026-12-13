// The signed-in phone negotiates through the broker. A short-lived Electron
// process owns the display stream, with a local-only handshake and a lease.
const http=require("node:http"),path=require("node:path");
const {randomUUID}=require("node:crypto"),{spawn}=require("node:child_process");
const sessions=new Map();
function stop(id,session){
  const s=sessions.get(id);
  if(!s||session&&s.session!==session)return;
  sessions.delete(id);clearTimeout(s.lease);s.child?.kill();s.server.close();
  s.reject(Error("Screen sharing ended."));
}
function renew(id,s){
  clearTimeout(s.lease);
  s.lease=setTimeout(()=>stop(id,s.session),18000);s.lease.unref();
}
function start(id,b){
  stop(id);
  if(!/^v=0/.test(b.sdp)||b.sdp.length>60000)throw Error("Invalid offer");
  return new Promise((resolve,reject)=>{
    const key="/"+randomUUID(),session=randomUUID();
    const config={sdp:b.sdp,monitor:String(b.monitor||""),audio:!!b.audio};
    const server=http.createServer((req,res)=>{
      if(req.url!==key||req.headers.origin){res.writeHead(403);res.end();return}
      if(req.method==="GET"){res.end(JSON.stringify(config));return}
      let body="";
      req.on("data",d=>{if(body.length<100000)body+=d});
      req.on("end",()=>{
        res.end("ok");server.close();
        try{
          const result=JSON.parse(body);
          if(!result.sdp)throw Error(result.error||"No display");
          s.bounds=result.bounds;
          resolve({success:true,sdp:result.sdp,monitors:result.monitors,selected:result.selected,session,audio:result.audio});
        }catch(e){reject(e);stop(id,session)}
      });
    });
    const s={server,session,reject};
    sessions.set(id,s);renew(id,s);
    server.once("error",()=>stop(id,session));
    server.listen(0,"127.0.0.1",()=>{
      if(sessions.get(id)!==s){server.close();return}
      const env={...process.env,JARVIS_LIVE_ENDPOINT:"http://127.0.0.1:"+server.address().port+key};
      delete env.ELECTRON_RUN_AS_NODE;
      const child=s.child=spawn(path.join(process.cwd(),"node_modules/electron/dist/electron.exe"),
        [path.join(process.cwd(),"overlay/live-host.cjs")],{windowsHide:true,stdio:"ignore",env});
      child.once("error",()=>stop(id,session));child.once("exit",()=>stop(id,session));
    });
  });
}
exports.mount=app=>app.post("/api/pc/rtc",async(req,res)=>{
  const id=req.remoteId,b=req.body||{};
  if(!id)return res.sendStatus(403);
  try{
    if(b.action==="start")return res.json(await start(id,b));
    const s=sessions.get(id);
    if(!s||s.session!==b.session)return res.status(410).json({error:"Stream closed. Restart live view."});
    if(b.action==="stop")stop(id,b.session);else renew(id,s);
    res.json({success:true});
  }catch{res.status(503).json({error:"Display unavailable. Use compatibility mode or unlock Windows."})}
});
exports.bounds=(id,session)=>{
  const s=sessions.get(id);
  if(!s?.bounds||session!==s.session)throw Error("Display changed. Restart live view.");
  return s.bounds;
};
