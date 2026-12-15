window.jarvisDesktop=function({$,JN,api,toast,wrap,img,start,S,badge,res,mark,pointer,fresh,releaseDrag}){
  const v=$("#rtc-screen"),quality=$("#quality"),audio=$("#rtc-audio"),monitor=$("#monitor");
  const drawer=$("#keydrawer"),input=$("#remote-text");
  let id,peer,lease,unmuted=false,zoom=1,x=0,y=0,block=0,old,lastTap=0;
  const touch=new Map();
  const fail=e=>toast(e.message||"Check the desktop connection.",true);
  const chord=keys=>api("/api/key",{keys}).catch(fail);
  const rtc=body=>api("/api/pc/rtc",body);
  const enabled=()=>quality.value==="rtc";
  quality.value=localStorage.getItem("jarvis.quality")||(JN.isNative?"rtc":"jpeg");
  function compat(){
    $("#fps-seg").hidden=enabled();audio.hidden=!enabled();monitor.hidden=!enabled()||monitor.options.length<2;
  }
  compat();
  quality.onchange=()=>{localStorage.setItem("jarvis.quality",quality.value);compat();if(S.streamWant)start()};
  monitor.onchange=()=>{if(S.streamWant)start()};
  function transform(){
    const bound=(a,length)=>Math.max(-length*(zoom-1)/2,Math.min(length*(zoom-1)/2,a));
    x=bound(x,wrap.clientWidth);y=bound(y,wrap.clientHeight);
    for(const el of [img,v])el.style.transform="translate("+x+"px,"+y+"px) scale("+zoom+")";
  }
  function expand(on){
    zoom=1;x=y=0;transform();
    if(on)screen.orientation?.lock?.("landscape").catch(()=>{});
    else screen.orientation?.unlock?.();
  }
  function measure(){
    const [a,b]=[...touch.values()];
    return b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}:a;
  }
  wrap.addEventListener("pointerdown",e=>{
    if(e.target!==v&&e.target!==img)return;
    e.target.setPointerCapture(e.pointerId);
    touch.set(e.pointerId,{x:e.clientX,y:e.clientY});old=measure();
    if(touch.size>1)block=performance.now()+480;
  });
  wrap.addEventListener("pointermove",e=>{
    if(!touch.has(e.pointerId))return;
    touch.set(e.pointerId,{x:e.clientX,y:e.clientY});const n=measure();
    if(n.d&&old.d){
      const prev=zoom;zoom=Math.min(5,Math.max(1,zoom*n.d/old.d));
      const r=wrap.getBoundingClientRect();
      x+=(n.x-r.left-r.width/2-x)*(1-zoom/prev);y+=(n.y-r.top-r.height/2-y)*(1-zoom/prev);
    }
    if(n.d||zoom>1){
      x+=n.x-old.x;y+=n.y-old.y;block=performance.now()+360;transform();
    }
    old=n;
  });
  function end(e){
    if(!touch.delete(e.pointerId))return;
    if(touch.size)old=measure();
    else if(!S.tapMode && performance.now()>block){
      if(performance.now()-lastTap<300){zoom=1;transform()}lastTap=performance.now();
    }
  }
  wrap.addEventListener("pointerup",end);wrap.addEventListener("pointercancel",end);
  $("#desk-keys").onclick=()=>{drawer.hidden=!drawer.hidden;if(!drawer.hidden)input.focus()};
  const mods=new Set();
  for(const k of ["Ctrl","Alt","Shift","Win","Esc","Tab","←","↑","↓","→","Enter","Backspace",...Array.from({length:12},(_,i)=>"F"+(i+1))]){
    const b=document.createElement("button");b.className="btn sm";b.textContent=k;
    b.onclick=()=>{
      if(["Ctrl","Alt","Shift","Win"].includes(k)){if(mods.has(k))mods.delete(k);else mods.add(k);b.classList.toggle("on",mods.has(k));input.focus();return}
      submit(({"←":"left","→":"right","↑":"up","↓":"down"})[k]||k);
    };$("#desk-chords").append(b);
  }
  function submit(k){
    chord([...mods,k].join("+"));mods.clear();
    drawer.querySelectorAll(".on").forEach(b=>b.classList.remove("on"));
  }
  input.onkeydown=e=>{
    if(e.isComposing)return;
    const key=e.key.toLowerCase().replace("arrow","");
    if(["control","alt","shift","meta"].includes(key))return;
    if(key==="enter"&&input.value&&!mods.size){e.preventDefault();api("/api/type",{text:input.value}).then(()=>input.value="").catch(fail);return}
    if(key.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!mods.size)return;
    if(key==="backspace"&&input.value)return;
    if(!/^(?:[a-z0-9]|f\d\d?|tab|enter|escape|left|right|up|down|delete|backspace|home|end)$/.test(key))return;
    e.preventDefault();
    if(e.altKey)mods.add("Alt");if(e.ctrlKey)mods.add("Ctrl");if(e.metaKey)mods.add("Win");if(e.shiftKey)mods.add("Shift");
    submit(key);
  };
  input.placeholder="Type here · Enter to send";
  input.addEventListener("beforeinput",e=>{
    if(!mods.size||!e.data||!/^[a-z0-9]$/i.test(e.data))return;
    e.preventDefault();submit(e.data.toLowerCase());
  });
  wrap.addEventListener("pointermove",e=>{
    if(e.pointerType!=="mouse"||drawer.hidden||!fresh()||!S.tapMode||performance.now()-e.timeStamp>150)return;
    if(e.target!==v&&e.target!==img)return;
    const b=e.target.getBoundingClientRect(),w=v.hidden?img.naturalWidth:v.videoWidth,h=v.hidden?img.naturalHeight:v.videoHeight;
    const scale=Math.min(b.width/w,b.height/h);
    const nx=(e.clientX-b.left-b.width/2)/(w*scale)+.5,ny=(e.clientY-b.top-b.height/2)/(h*scale)+.5;
    if(!(nx>=0&&nx<=1&&ny>=0&&ny<=1))return;
    pointer.send("point",{nx,ny,session:id});
  });
  wrap.oncontextmenu=e=>{e.preventDefault();if(!drawer.hidden&&S.tapMode&&fresh())pointer.send("click",{button:"right"})};
  wrap.addEventListener("wheel",e=>{if(!drawer.hidden){e.preventDefault();if(fresh())pointer.send("scroll",{dy:-Math.sign(e.deltaY)})}},{passive:false});
  audio.onclick=()=>{unmuted=!unmuted;v.muted=!unmuted;audio.textContent=unmuted?"Audio on":"Audio off";if(unmuted)v.play().catch(fail)};
  function stop(){
    if(wrap.classList.contains("expanded"))expand(false);
    clearInterval(lease);peer?.close();peer=null;
    if(id)rtc({action:"stop",session:id}).catch(()=>{});id=null;
    v.pause();v.srcObject=null;v.hidden=true;img.hidden=false;
    touch.clear();zoom=1;x=y=0;transform();
  }
  async function play(ctrl,fallback){
    compat();const pc=peer=new RTCPeerConnection({iceServers:[]});
    const media=new MediaStream();v.srcObject=media;v.muted=!unmuted;
    v.hidden=false;img.hidden=true;
    const alive=()=>!ctrl.signal.aborted&&pc===peer;
    const fallbackNow=()=>{if(alive())fallback()};
    pc.onconnectionstatechange=()=>{if(alive()&&pc.connectionState!=="connected")releaseDrag()};
    pc.ontrack=e=>{
      if(!alive())return;
      if(e.track.kind==="video"){
        try {
          if("jitterBufferTarget" in e.receiver)e.receiver.jitterBufferTarget=0;
          else if("playoutDelayHint" in e.receiver)e.receiver.playoutDelayHint=0;
        }catch{}
      }
      media.addTrack(e.track);
      v.play().catch(()=>{v.muted=true;v.play().catch(fallbackNow)});
    };
    pc.addTransceiver("video",{direction:"recvonly"});pc.addTransceiver("audio",{direction:"recvonly"});
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise(resolve=>{
      pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==="complete")resolve()};
      if(pc.iceGatheringState==="complete")resolve();setTimeout(resolve,1200);
    });
    if(!alive())return;
    const d=await rtc({action:"start",monitor:monitor.value,audio:true,sdp:pc.localDescription.sdp});
    if(!alive()){rtc({action:"stop",session:d.session}).catch(()=>{});return}
    id=d.session;monitor.replaceChildren(...d.monitors.map(m=>new Option(m.name,m.id,false,d.selected===m.id)));
    audio.disabled=!d.audio;audio.textContent=!d.audio?"No audio":unmuted?"Audio on":"Audio off";compat();
    await pc.setRemoteDescription({type:"answer",sdp:d.sdp});
    if(!alive())return;
    let last=performance.now(),sample=last,heartbeat=last,frames=0,started=false;
    const update=(now,info)=>{
      if(!alive())return;
      last=performance.now();mark();frames++;
      if(!started||last-sample>1000){
        wrap.classList.add("ready");badge("Live",true);
        res.textContent="WebRTC · "+v.videoWidth+" × "+v.videoHeight+(started?" · "+Math.round(1000*frames/(last-sample))+" FPS":"");
        frames=0;sample=last;started=true;
      }
      v.requestVideoFrameCallback(update);
    };
    v.requestVideoFrameCallback(update);
    lease=setInterval(()=>{
      const now=performance.now();
      if(now-last>(started?5000:7600)||["closed","failed"].includes(pc.connectionState))return fallbackNow();
      if(now-heartbeat>4200){heartbeat=now;rtc({action:"keep",session:id}).catch(fallbackNow)}
    },650);
  }
  return {enabled,compat,stop,play,expand,connected:()=>!peer||peer.connectionState==="connected",session:()=>id,suppressClick:()=>performance.now()<block};
};
