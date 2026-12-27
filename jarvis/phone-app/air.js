// Only hand poses and transfer metadata cross the pairing. Camera frames never do.
(() => {
  function pose(points,world,aspect=1) {
    if (!points || points.length!==21) return "";
    const dist=(a,b)=>Math.hypot((points[a].x-points[b].x)*aspect,points[a].y-points[b].y);
    if(dist(0,9)<.061 || dist(5,17)<dist(0,9)*.29)return "";
    const joint=t=>{
      const axis=k=>["x","y","z"].map(c=>world[k][c]-world[t-2][c]);
      const a=axis(t-3),b=axis(t-1);
      const cos=a.reduce((sum,v,i)=>sum+v*b[i],0)/(Math.hypot(...a)*Math.hypot(...b));
      return Math.acos(Math.max(-1,Math.min(1,cos)))*180/Math.PI;
    };
    const angles=world?.length===21?[8,12,16,20].map(joint):null;
    const ratios=[8,12,16,20].map(t=>dist(t,0)/Math.max(.001,dist(t-2,0)));
    const thumb=dist(4,5)/dist(5,17);
    if(ratios.every(r=>r>1.12) && thumb>.30 && (!angles||angles.filter(a=>a>137).length>=3))return "palm";
    if(ratios.every(r=>r<1.02) && thumb<.91 && dist(4,0)<dist(2,0)*1.53 &&
       (!angles||angles.filter(a=>a<123).length>=3))return "fist";
    return "";
  }

  window.jarvisAir = function({phone,native,JN,$,pane,tabScreen,message,btn,row,action,options,send,sendFiles,pickFolder,openFile,peer,signal,sync}){
    let session,selection,active=false;
    const partner=phone?"laptop":"phone";
    function label(text){
      const el=$("#air-status");
      if(el&&el.textContent!==text)el.textContent=text;
    }
    function setPower(on){
      const power=$("#air-power");
      if(!power)return;
      power.setAttribute("aria-checked",String(on));
      power.textContent=on?"Turn off":"Turn on";
      $("#air-help").hidden=true;
      $("#air-config").hidden=on;
      $("#air-panel").classList.toggle("camera-on",on);
    }
    function stop(reason="",notify=true){
      const s=session;
      session=null;
      if(s){
        clearTimeout(s.timer);clearTimeout(s.watch);clearTimeout(s.deadline);clearTimeout(s.inference);
        s.clearTrails?.();
        s.cleanup?.();
        s.stream?.getTracks().forEach(t=>t.stop());
        s.model?.close();
        if(s.video)s.video.srcObject=null;
        if(notify && s.key)s.rpc("leave").catch(()=>{});
      }
      setPower(false);
      if(active){
        $("#air-panel").removeAttribute("data-phase");
        $("#air-pose").textContent="Camera off";
        label(reason||"Ready when you are.");
      }
    }
    function leave(){stop();active=false;selection=null}
    // Keep the camera session active when the panel is minimized. Detection
    // resumes when Chromium delivers frames again; the user ends it with the
    // visible Turn off control after restoring the panel.
    signal.addEventListener("abort",leave,{once:true});
    function fileSelection(files){
      if(!files.length)return;
      if(files.length>35){message("Choose up to 35 files at once.",true);return}
      stop();selection={files,title:files.length===1?files[0].name:files.length+" files"};
      $("#air-source").value="files";config();
    }
    function config(){
      const mode=$("#air-source").value;
      $("#air-quick").closest("label").hidden=mode==="receive";
      $("#air-text").hidden=mode!=="text";
      $("#air-pick").hidden=mode!=="files";
      $("#air-folder").hidden=mode!=="files"||!pickFolder;
      $("#air-pick").textContent=selection?.title||"Choose files";
      const tips={
        receive:"When the item appears, hold a fist here, then open your hand.",
        files:"Choose files, then hold an open palm here and close it into a fist.",
        context:"Turn on, click the window showing your document, photo or video, then hold up your palm and close your fist.",
        text:"Paste a web address, clipboard text or a note. Show your palm, then close your fist.",
        chat:"Grab the last 16 messages of this conversation with a palm, then a fist."
      };
      label(tips[mode]);
    }
    function show(shared){
      tabScreen("air");active=true;
      sync?.();
      if(!phone&&!options.localVision)options.handEngine().then(engine=>engine.prepareAirHands?.()).catch(()=>{});
      pane.innerHTML='<div id="air-panel"><div class="split"><h2>Air Handoff</h2>'+
        '<button id="air-power" role="switch" aria-label="Air Handoff camera" aria-checked="false">Turn on</button></div>'+
        '<div class="air-lens"><video id="air-video" muted playsinline autoplay></video><canvas id="air-trails" aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none"></canvas><div class="air-orbit" aria-hidden="true">'+
        Array.from({length:24},(_,i)=>'<i style="--i:'+i+'"></i>').join("")+'</div><span id="air-pose">Camera off</span></div>'+
        '<div id="air-status" role="status"></div><div id="air-help" hidden role="alert"><strong></strong><p></p></div><div id="air-config">'+
        '<select id="air-source" aria-label="Air Handoff direction and item"><option value="receive">Receive from '+partner+'</option>'+
        '<option value="files">Send files or photos</option>'+(!phone?'<option value="context">What I’m viewing</option>':'')+
        '<option value="text">Send a link or note</option><option value="chat">Send conversation</option></select>'+
        '<button id="air-pick" hidden>Choose files</button><button id="air-folder" hidden>Choose folder</button><input id="air-files" type="file" multiple hidden>'+
      '<textarea id="air-text" placeholder="Paste a link or enter text" maxlength="48000" hidden></textarea>'+ 
      '<label class="air-quick"><input id="air-quick" type="checkbox" checked> Quick send · only the sending camera is needed</label></div>'+ 
      '<p class="fine">Quick send: on the laptop, leave What I’m viewing selected for the frontmost window or picture, then show your palm and close your hand. On the phone, pick files or a note first. The receiver needs no camera and can stay in the background.</p></div>';
      $("#air-source").value=phone?"receive":"context";
      $("#air-power").onclick=()=>session?stop():start();
      $("#air-source").onchange=config;
      $("#air-folder").onclick=()=>pickFolder(f=>fileSelection([f]));
      $("#air-pick").onclick=()=>$("#air-files").click();
      $("#air-files").onchange=e=>{fileSelection(Array.from(e.target.files));e.target.value=""};
      config();
      if(shared?.context&&!phone){$("#air-source").value="context";config()}
      else if(shared?.files)fileSelection(shared.files);
      else if(shared?.text){$("#air-source").value="text";$("#air-text").value=shared.text;config()}
    }
    async function payload(){
      const mode=$("#air-source").value;
      if(mode==="receive")return null;
      if(mode==="files"){
        if(!selection)throw Error("Choose your files first.");
        return selection;
      }
      if(mode==="chat"){
        const messages=await options.conversation();
        if(!messages.length)throw Error("Start a conversation first.");
        return {kind:"chat",messages,title:"Jarvis conversation"};
      }
      if(mode==="text"){
        const text=$("#air-text").value.trim();
        if(!text)throw Error("Enter a link or some text first.");
        const url=/^https?:\/\/\S+$/i.test(text)?new URL(text):null;
        return {kind:url?"link":"note",text,title:url?url.hostname:"Shared note"};
      }
      return {context:true};
    }
    function fail(s,e){
      if(session!==s)return;
      stop("Camera off");
      const code=e?.name;
      const reason=code==="NotAllowedError"?(phone?"Allow Camera under Android Settings → Apps → Jarvis → Permissions.":"Allow the Jarvis camera prompt and turn on desktop camera access in Windows Settings → Privacy & security → Camera."):code==="NotFoundError"?"No webcam found. Connect a camera and check the camera key.":
        code==="NotReadableError"?"Close other camera apps and retry.":e?.message||"Check camera permissions and reconnect.";
      const help=$("#air-help");
      const connection=/timed out|sharing service is restarting|paired|contact|connection|unreachable|session ended|reconnect|network|pair again|looking for your laptop|couldn.t connect/i.test(reason);
      const timeout=code==="TimeoutError"||/No camera frames|did not start the camera/.test(reason);
      $("#air-status").textContent="";
      help.querySelector("strong").textContent=connection?"Connection interrupted":timeout?"Camera took too long":/Allow|permission/i.test(reason)?"Camera permission needed":"Air Handoff stopped";
      help.querySelector("p").textContent=reason+(timeout&&!phone?" If Windows camera discovery hangs, close camera apps and run Repair Jarvis Camera.cmd in the Jarvis folder, or restart Windows.":"");
      help.hidden=false;
      $("#air-power").textContent="Retry";
      help.scrollIntoView({block:"nearest"});
    }
    function advance(s,phase){
      s.phase=phase;s.lastPose="";s.frames=0;s.since=0;
      $("#air-panel").dataset.phase=phase;
    }
    // Map mirrored, centre-cropped camera coordinates to the preview. Only
    // the current five targets and interpolated positions are kept in memory.
    function fingerTrails(s){
      if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
      const c=$("#air-trails"),g=c.getContext("2d");
      if(!g)return;
      const silver="#e4e4e5";
      let tips,nowAt=0,shown=0,previous=0;
      function frame(now){
        if(session!==s)return;
        const dt=Math.min(60,now-previous);
        previous=now;
        const live=tips && now-nowAt<320;
        shown+=((live?1:0)-shown)*(1-Math.exp(-dt/75));
        if(shown<.01&&!live){g.clearRect(0,0,c.width,c.height);tips=null;return}
        const w=c.clientWidth,h=c.clientHeight,k=Math.min(window.devicePixelRatio,2);
        if(c.width!==Math.round(w*k)||c.height!==Math.round(h*k)){
          c.width=Math.round(w*k);c.height=Math.round(h*k);g.setTransform(k,0,0,k,0,0);
        }
        g.clearRect(0,0,w,h);
        const vw=s.video.videoWidth||w,vh=s.video.videoHeight||h;
        const scale=Math.max(w/vw,h/vh),dw=vw*scale,dh=vh*scale;
        const folded=s.phase==="carrying"||s.phase==="grabbing"||s.phase==="open";
        const cx=w*.5+(.5-tips[5].x)*dw,cy=h*.5+(tips[5].y-.5)*dh;
        g.globalCompositeOperation="lighter";
        tips.slice(0,5).forEach((p,i)=>{
          const a=now*.003+i*Math.PI*.4;
          const endX=folded?cx+Math.cos(a)*13:w*.5+(.5-p.x)*dw;
          const endY=folded?cy+Math.sin(a)*13:h*.5+(p.y-.5)*dh;
          const ease=1-Math.exp(-dt/51);
          p.px=p.px==null?endX:p.px+(endX-p.px)*ease;
          p.py=p.py==null?endY:p.py+(endY-p.py)*ease;
          const x=p.px,y=p.py;
          g.strokeStyle=g.fillStyle=silver;
          const bow=.144+.078*Math.cos(a);
          g.globalAlpha=shown*.38;
          g.lineWidth=1.15;
          g.beginPath();g.moveTo(cx,cy);
          g.quadraticCurveTo((cx+x)/2+(y-cy)*bow,(cy+y)/2-(x-cx)*bow,x,y);g.stroke();
          g.globalAlpha=shown*.16;g.beginPath();g.arc(x,y,5,0,Math.PI*2);g.fill();
          g.globalAlpha=shown;g.fillStyle="white";g.beginPath();g.arc(x,y,2,0,Math.PI*2);g.fill();
        });
        s.paint=requestAnimationFrame(frame);
      }
      s.track=points=>{
        if(points?.length!==21)return;
        nowAt=performance.now();
        if(!tips){tips=Array.from({length:6},()=>({}));s.paint=requestAnimationFrame(frame)}
        [4,8,12,16,20,9].forEach((key,i)=>{
          tips[i].x=points[key].x;tips[i].y=points[key].y;
        });
      };
      s.clearTrails=()=>{cancelAnimationFrame(s.paint);g.clearRect(0,0,c.width,c.height)};
    }
    function connected(){
      const s=session;
      if(!s||s.target)return;
      const target=peer()?.id;
      if(!target)return;
      s.target=target;
      if(s.direct){
        s.ready=true;s.contact=performance.now();advance(s,"palm");
        label("Ready · show your palm, then close your hand to send.");
        return;
      }
      s.rpc=(op,extra={})=>action("air",{peer:target,op,key:s.key,tracking:!!s.frameAt,...extra});
      exchange(s,"join");
    }
    function observe(s,points,world){
      if(session!==s)return;
      const now=performance.now(), next=pose(points,world,s.video.videoWidth/s.video.videoHeight || 1);
      const first=!s.frameAt;
      s.frameAt=now;s.track?.(points);
      if(s.direct&&s.target){s.contact=now;s.ready=true}
      if(first){
        if(!s.target)label("Looking for a paired device…");
        else if(!s.direct&&s.key&&!s.busy)exchange(s,"poll");
      }
      const tag=next==="palm"?"Open palm":next==="fist"?"Fist":"Camera on";
      if($("#air-pose").textContent!==tag)$("#air-pose").textContent=tag;
      if(!next || s.lastPose!==next || now-s.previous>350){
        s.lastPose=next;s.since=now;s.frames=0;
      }
      s.previous=now;
      if(!next || ++s.frames<3 || now-s.since<140 || s.busy || !s.ready || now-s.contact>1900)return;
      if(s.phase==="palm" && next==="palm"){
        advance(s,"grab");s.armAt=now;label("Close your hand to grab.");JN?.vibrate?.(10);
      }else if(s.phase==="grab" && next==="fist"){
        window.jarvisPalm?.($("#shade"),true);
        advance(s,"grabbing");
        if(s.item.context){
          label("Reading your active window…");
          // Polling continues while the foreground app responds to UI Automation.
          Promise.resolve().then(()=>options.contextHandle?.()).then(handle=>action("airContext",{handle:Number(handle)||0})).then(item=>{
            if(session!==s||s.phase!=="grabbing")return;
            if(!s.ready)throw Error("Connection changed. Turn on both devices and try again.");
            if(!item.parts&&!item.batchParts&&item.kind!=="link")throw Error("Click the item you want to share and try again.");
            s.item={...item,wasContext:true};
            if(s.direct)deliver(s);
            else if(s.busy)s.queuedGrab=true;
            else exchange(s,"grab");
          }).catch(e=>fail(s,e));
        }else if(s.direct){label("Sending…");deliver(s)}
        else{label("Picking up…");exchange(s,"grab")}
      }else if(s.phase==="catch" && next==="fist"){
        advance(s,"open");label("Open your hand to receive.");JN?.vibrate?.(12);
      }else if(s.phase==="open" && next==="palm"){
        window.jarvisPalm?.($("#shade"),false);
        JN?.vibrate?.(18);
        advance(s,"release");label("Releasing…");exchange(s,"release");
      }
    }
    async function deliver(s){
      if(peer()?.id!==s.target)return fail(s,Error("Device changed. Select your device again."));
      const item=s.item;
      JN?.vibrate?.(20);
      try{
        if(item.batchParts)await action("openBatch",{peer:s.target,list:item.batchParts,air:true});
        else if(item.files)await sendFiles(item.files,true);
        else if(item.parts)await openFile(item.parts,item.page,true);
        else await send(item.kind,{...item,air:true});
        if(session===s){
          s.offer=null;s.ready=true;
          // Keep dynamic "What I'm viewing" mode active for consecutive gestures while minimized.
          if(item.wasContext)s.item={context:true};
          advance(s,"palm");label("Sent. Show your palm when you’re ready to send again.");
        }
      }catch(e){
        if(session===s){
          if(item.wasContext)s.item={context:true};
          advance(s,"palm");label("Transfer failed. Show your palm to retry.");
        }
        message(e.message||"Check your connection and send again.",true);
      }
    }
    async function exchange(s,op){
      if(session!==s || s.busy)return;
      clearTimeout(s.timer);s.busy=true;
      try{
        const reply=await s.rpc(op,{id:s.offer,title:op==="grab"?s.item.title:undefined,sending:!!s.item});
        if(session!==s){
          if(op==="join")s.rpc("leave",{key:reply.key}).catch(()=>{});
          return;
        }
        if(op==="release"){
          s.offer=null;advance(s,"waitGrab");label("Ready. Waiting for the next handoff.");
          JN?.vibrate?.(25);return;
        }
        s.key=reply.key;s.contact=performance.now();s.ready=reply.ready;
        s.retries=0;s.reconnecting=0;
        if(s.phase==="grabbing"&&op==="poll"&&!s.ready)throw Error("Connection changed. Turn on both devices and try again.");
        if(!s.frameAt){
          label((reply.online?"Connected · ":"")+(s.video.videoWidth?"Loading hand tracking…":performance.now()-s.started>3600?"Check the camera permission prompt…":"Starting camera…"));
          return;
        }
        if(reply.offer){
          const offer=reply.offer;
          if(offer.released && s.item){
            if(s.offer!==offer.id)throw Error("Gesture changed. Start again.");
            await s.rpc("claim",{id:s.offer});
            if(session===s)await deliver(s);
            return;
          }
          if(s.offer!==offer.id){
            s.offer=offer.id;
            advance(s,s.item?"carrying":"catch");
            s.until=performance.now()+offer.remaining;JN?.vibrate?.(22);
          }
          if(s.phase!=="open")label(offer.title+" · "+(s.item?"Move your fist to the "+partner:"Show your fist, then open it")+" · "+Math.ceil(offer.remaining/1000)+"s");
        }else if(s.offer){
          stop("Handoff cancelled. Nothing sent. Turn on to retry.");return;
        }else if(!reply.ready){
          advance(s,"waiting");
          label(reply.loading?"Connected · Starting the other camera…":!reply.online?"Turn on Air Handoff on your "+partner+".":s.item?"Choose Receive on the other device.":"Choose something to send on the other device.");
        }else if(["waiting","starting"].includes(s.phase) || s.phase==="grab" && performance.now()-s.armAt>4000){
          advance(s,s.item?"palm":"waitGrab");
          label(s.item?.context?"Focus the item, then hold up your palm.":s.item?"Hold your palm up to begin.":"Ready. Grab an item on your "+partner+".");
        }
      }catch(e){
        // Only the idle handshake may reconnect. Never replay a gesture or a transfer.
        if(session===s && !s.offer && (op==="join"||op==="poll") &&
           /unreachable|timed out|sharing service is restarting|session ended|looking for your laptop|couldn.t connect/i.test(e.message) && (s.retries||0)<2){
          s.retries=(s.retries||0)+1;
          s.ready=false;
          s.contact=0;
          s.reconnecting=performance.now();
          if(/session ended/i.test(e.message))s.key=null;
          advance(s,"waiting");
          label("Reconnecting to your "+partner+"…");
        }else fail(s,e);
      }
      finally{
        s.busy=false;
        if(session===s&&s.queuedGrab){
          s.queuedGrab=false;
          if(s.ready)void exchange(s,"grab");else fail(s,Error("Connection changed. Please try again."));
        }else if(session===s)s.timer=setTimeout(()=>exchange(s,s.key?"poll":"join"),s.offer?140:!s.frameAt?650:s.ready?400:210);
      }
    }
    async function start(){
      if(!active||document.hidden)return;
      let item;
      try{item=await payload()}catch(e){return message(e.message,true)}
      if(!active||session||document.hidden)return;
      const s=session={item,direct:!!item&&$("#air-quick")?.checked===true,started:performance.now(),video:$("#air-video"),frameAt:0,contact:0};
      message();setPower(true);advance(s,"starting");label("Starting camera…");
      $("#air-power").scrollIntoView({block:"nearest"});
      const startTime=performance.now();
      connected();
      if(!s.target)sync?.();
      s.watch=setInterval(()=>{
        if(session!==s)return;
        const now=performance.now();
        if(!s.contact && s.target && now-(s.reconnecting||startTime)>10500)
          return fail(s,Error("Laptop unreachable. Check Wi-Fi or Tailscale and open Jarvis on both devices."));
        if(!s.target && now-startTime>9000)
          return fail(s,Error("No device selected. Open Jarvis on both devices and choose your phone under Devices."));
        if(document.visibilityState!="hidden"&&!s.frameAt && s.video.videoWidth && now-startTime>24000)
          return fail(s,Error("Camera started, but hand tracking could not load. Refresh Jarvis, then retry."));
        if(document.visibilityState!="hidden"&&(!s.frameAt && now-startTime>24000 || s.frameAt && now-s.frameAt>4000))
          return fail(s,Error("No camera frames. Check camera access, close other camera apps and retry."));
        if(document.visibilityState!=="hidden"&&!s.direct&&s.contact && now-s.contact>(s.offer?4250:8200))fail(s,Error("Lost contact. Check both devices and turn on again."));
      },450);
      try{
        fingerTrails(s);
        if(!phone&&!options.localVision){
          const engine=await options.handEngine();
          if(session!==s)return;
          s.cleanup=engine.watchAirHands(s.video,(points,world)=>observe(s,points,world),reason=>{
            const hints={
              NotAllowedError:"Allow Camera in the address bar and Windows Settings → Privacy & security → Camera. Then try again.",
              NotFoundError:"No webcam found. Check the camera key, connect your webcam and try again.",
              NotReadableError:"Close other camera apps and check the webcam privacy switch, then retry.",
              TimeoutError:"Windows did not start the camera. Accept the browser prompt and select Integrated Camera in site settings, then retry.",
              InsecureContext:"Open http://localhost:3000/continuity on this laptop to enable camera access."
            };
            fail(s,Error(hints[reason.split(":")[0]]||"Hand tracking failed. Refresh Jarvis on localhost and retry."));
          });
        }else{
          if(native)await native.camera();
          if(session!==s)return;
          if(!navigator.mediaDevices?.getUserMedia)throw Error("Use the Android app or open a secure camera page.");
          // Windows virtual webcams can stall enumeration. Still try the
          // default camera and leave the startup watchdog in charge.
          const devices=phone?[]:await Promise.race([
            navigator.mediaDevices.enumerateDevices().catch(()=>[]),new Promise(resolve=>setTimeout(()=>resolve([]),1200))
          ]);
          const builtIn=devices.find(d=>d.kind==="videoinput"&&/integrated camera|integrated webcam|built.in camera/i.test(d.label));
          if(session!==s)return;
          const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{...(builtIn?{deviceId:{ideal:builtIn.deviceId}}:{facingMode:"user"}),width:{ideal:640},height:{ideal:480},frameRate:{ideal:20}}});
          if(session!==s){stream.getTracks().forEach(t=>t.stop());return}
          s.stream=stream;s.video.srcObject=stream;
          stream.getVideoTracks()[0].onended=()=>fail(s,Error("Camera stopped. Check permissions and turn on again."));
          await s.video.play();
          if(session!==s)return;
          label("Loading hand tracking…");
          const {HandLandmarker}=await import("./air-vision.js");
          if(session!==s)return;
          const model=await HandLandmarker.createFromOptions({wasmLoaderPath:"/air-runtime.js",wasmBinaryPath:"/air-runtime.wasm"},{
            baseOptions:{modelAssetPath:"/air-hand.task",delegate:"CPU"},runningMode:"VIDEO",numHands:1});
          if(session!==s){model.close();return}
          s.model=model;
          const frame=()=>{
            if(session!==s)return;
            try{
              if(s.video.readyState>=2 && s.time!==s.video.currentTime){
                s.time=s.video.currentTime;
                const result=model.detectForVideo(s.video,performance.now());
                observe(s,result.landmarks[0],result.worldLandmarks?.[0]);
              }
              s.inference=setTimeout(frame,60);
            }catch{fail(s,Error("Hand tracking stopped. Turn the camera on again."))}
          };
          frame();
        }

      }catch(e){fail(s,e)}
    }
    return {show,leave,connected,drop:files=>{if(!active)return false;fileSelection(files);return true}};
  };
})();
