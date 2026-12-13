window.jarvisBridges=function({phone,native,JN,$,pane,tabScreen,action,btn,row,message,esc,sendFile,signal}){
  let stream,pc,timer,mode,sharing=false,run=0,facing="environment",incoming=[];
  function stop(){
    run++;clearTimeout(timer);
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    pc?.close();pc=null;
    if(mode==="camera"&&phone)action("cameraEnd").catch(()=>{});
    if(sharing)action("noticeClear").catch(()=>{});
    sharing=false;mode=null;incoming=[];
  }
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden&&mode){
      stop();pane.innerHTML="<p>Sharing paused for privacy. Open this tool again to reconnect.</p>";
    }
  },{signal});
  const err=e=>message(e.message||"Check the connection and retry.",true);
  async function gather(connection,description){
    await connection.setLocalDescription(description);
    if(connection.iceGatheringState!=="complete")await new Promise(resolve=>{
      connection.onicegatheringstatechange=()=>{if(connection.iceGatheringState==="complete")resolve()};
      setTimeout(resolve,1600);
    });
    return connection.localDescription.sdp;
  }
  async function camera(){
    tabScreen("camera");mode="camera";const key=run;
    pane.innerHTML='<h2>Phone camera</h2><video id="feed" muted autoplay playsinline></video>'+
      (phone?row(btn("snapshot","Send photo","primary"),btn("scan","Scan PDF"),btn("flip","Flip"))+row(btn("broadcast","Share live with laptop"))+
        '<h2>Read or ask</h2><input id="photoQuestion" placeholder="Explain this question"><p>These actions send one frame to your configured vision provider. Jarvis records the answer on the laptop.</p>'+
        row(btn("ocr","Extract text"),btn("solve","Ask Jarvis"))+'<div id="answerPhoto" class="copy"></div>':
        '<p>On your phone, open Camera and choose Share live with laptop. Keep both panels open.</p>'+row(btn("camera","Reconnect")))+
      row(btn("send","Close camera"));
    const video=$("#feed");
    if(phone){
      try{
        if(native)await native.camera();
        if(key!==run)return;
        const local=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:facing},width:{ideal:1920},height:{ideal:1080}},audio:false});
        if(key!==run){local.getTracks().forEach(t=>t.stop());return}
        stream=local;video.srcObject=local;await video.play();
      }catch{if(key===run)message("Allow camera access in Android settings, close other camera apps and retry.",true)}
      return;
    }
    let tries=0;
    async function watch(){
      const offer=await action("cameraGet");
      if(key!==run)return;
      if(!offer.sdp){
        if(tries++<50)timer=setTimeout(()=>watch().catch(err),1300);
        else message("No stream yet. Start sharing on your phone and tap Reconnect.",true);
        return;
      }
      const conn=pc=new RTCPeerConnection({iceServers:[]});
      conn.ontrack=e=>{video.srcObject=new MediaStream([e.track]);video.play().catch(err)};
      conn.onconnectionstatechange=()=>{
        if(key===run&&["failed","disconnected"].includes(conn.connectionState)){
          video.srcObject=null;message("Camera disconnected. Start sharing again on your phone.",true);
        }
      };
      await conn.setRemoteDescription({type:"offer",sdp:offer.sdp});
      const sdp=await gather(conn,await conn.createAnswer());
      if(key===run)await action("cameraAnswer",{sdp,id:offer.id});
    }
    watch().catch(err);
  }
  async function broadcast(){
    if(!stream)throw Error("Open your camera first.");
    const key=run;pc?.close();clearTimeout(timer);
    const conn=pc=new RTCPeerConnection({iceServers:[]});
    conn.addTransceiver(stream.getVideoTracks()[0],{direction:"sendonly",streams:[stream]});
    const sdp=await gather(conn,await conn.createOffer());
    if(key!==run)return;
    const {id}=await action("cameraOffer",{sdp});
    message("Open Phone camera in laptop Continuity. Close this panel to stop.");
    let tries=0;
    async function wait(){
      if(key!==run)return;
      const result=await action("cameraCheck",{id});
      if(key!==run)return;
      if(result.answer){
        await conn.setRemoteDescription({type:"answer",sdp:result.answer});return;
      }
      if(tries++<55)timer=setTimeout(()=>wait().catch(err),1100);
      else message("Laptop did not answer. Tap Share live to retry.",true);
    }
    conn.onconnectionstatechange=()=>{
      if(key===run)message(conn.connectionState==="connected"?"Live on laptop · Close camera to stop":"Camera · "+conn.connectionState);
    };
    wait().catch(err);
  }
  // One-page PDF with the original JPEG stream, no cloud conversion.
  async function capture(scan){
    const v=$("#feed");
    if(!v?.videoWidth)throw Error("Wait for the camera to start.");
    const c=document.createElement("canvas");c.width=v.videoWidth;c.height=v.videoHeight;
    const g=c.getContext("2d");if(scan)g.filter="grayscale(1) contrast(1.19)";g.drawImage(v,0,0);
    const jpeg=await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",.92));
    if(!jpeg)throw Error("Camera capture failed. Try again.");
    if(!scan)return sendFile(new File([jpeg],"Camera "+Date.now()+".jpg",{type:"image/jpeg"}));
    const w=c.width/2,h=c.height/2,parts=[],offsets=[0];let count=0;
    const add=x=>{parts.push(x);count+=typeof x==="string"?x.length:x.size};
    const obj=(n,body)=>{offsets.push(count);add(n+" 0 obj\n"+body+"\nendobj\n")};
    add("%PDF-1.4\n");
    obj(1,"<< /Type /Catalog /Pages 2 0 R >>");
    obj(2,"<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
    obj(3,"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+w+" "+h+"] /Resources << /XObject << /Photo 5 0 R >> >> /Contents 4 0 R >>");
    const cmd="q "+w+" 0 0 "+h+" 0 0 cm /Photo Do Q\n";
    obj(4,"<< /Length "+cmd.length+" >>\nstream\n"+cmd+"endstream");
    offsets.push(count);add("5 0 obj\n<< /Type /XObject /Subtype /Image /Width "+c.width+" /Height "+c.height+" /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /DCTDecode /Length "+jpeg.size+" >>\nstream\n");
    add(jpeg);add("\nendstream\nendobj\n");
    const end=count;add("xref\n0 6\n0000000000 65535 f \n");
    for(const offset of offsets.slice(1))add(String(offset).padStart(10,"0")+" 00000 n \n");
    add("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+end+"\n%%EOF\n");
    await sendFile(new File(parts,"Scan "+Date.now()+".pdf",{type:"application/pdf"}));
  }
  async function notices(){
    tabScreen("notices");mode="notices";
    const key=run;
    if(phone){
      pane.innerHTML='<h2>Phone notifications</h2><p>Choose an app with active notifications. Message previews are sent to the laptop over your current network only while this panel is open. Use trusted Wi-Fi. Replies require approval on this phone.</p>'+
        row(btn("access","Android access"),btn("notices","Refresh apps"))+'<div id="chooser"></div>';
      if(!native)throw Error("Use the installed Android app for notifications.");
      const list=await native.notices({app:""});
      if(key!==run)return;
      $("#chooser").innerHTML=list.apps.length?'<select id="noticeApp" aria-label="Share from">'+list.apps.map(a=>'<option>'+esc(a)+'</option>').join("")+'</select>'+row(btn("mirror","Share previews","primary")):"<p>No eligible notifications right now.</p>";
      return;
    }
    pane.innerHTML='<h2>Phone notifications</h2><p>Choose an app and tap Share previews on your phone.</p><div id="inbox"></div>';
    let previous="";
    async function poll(){
      const {list}=await action("noticeList");
      if(key!==run)return;
      if(previous!==JSON.stringify(list)){
        previous=JSON.stringify(list);incoming=list;
        const groups=new Map();
        for(const n of list)groups.set(n.title,(groups.get(n.title)||0)+1);
        $("#inbox").innerHTML=(list.length?"<h2>"+list.length+" previews · "+groups.size+" sources</h2>":"")+
          list.map((n,i)=>'<div class="card"><strong>'+esc(n.title)+'</strong><p>'+esc(n.body)+'</p>'+
          (n.reply?'<input id="response'+i+'" placeholder="Reply" maxlength="450"><button data-act="reply" data-ref="'+i+'">Review on phone</button>':"")+'</div>').join("");
      }
      timer=setTimeout(()=>poll().catch(err),2300);
    }
    poll().catch(err);
  }
  async function mirror(){
    const key=run,app=$("#noticeApp").value;
    sharing=true;
    $("#chooser").innerHTML="<h2>Sharing · "+esc(app)+"</h2>"+row(btn("notices","Stop sharing"));
    async function share(){
      const {entries}=await native.notices({app});
      if(run!==key)return;
      const {reply}=await action("noticeShare",{entries});
      if(run!==key)return;
      if(reply)try{await native.reply(reply);message("Reply sent.")}catch(e){err(e)}
      if(run===key)timer=setTimeout(()=>share().catch(err),2200);
    }
    share().catch(err);
  }
  async function network(){
    tabScreen("network");mode="network";
    const key=run;
    const alt=localStorage.getItem("jarvis.alt");
    pane.innerHTML='<h2>Connection</h2><p>For use away from home, connect both devices to your private mesh VPN. Never expose the Jarvis port to the public internet.</p>'+
      (alt?row(btn("switchNetwork","Switch to "+alt)):"")+
      (localStorage.getItem("jarvis.wake")?row(btn("wake","Wake laptop on local Wi-Fi")):"")+'<div id="adapters"></div>';
    const d=await action("network");if(key!==run)return;
    const other=d.vpn?"http://"+d.vpn+":3311":"";
    if(other&&other!==JN.base&&!alt)localStorage.setItem("jarvis.alt",other);
    $("#adapters").innerHTML=(other&&other!==JN.base&&!alt?row(btn("switchNetwork","Switch to VPN")):!other?"<p>No compatible private VPN address detected on the laptop.</p>":"")+
      '<h2>Wake-on-LAN</h2><p>Choose a laptop adapter that supports waking from sleep. The phone must be on the same local network.</p>'+
      '<select id="adapter">'+d.adapters.map(a=>'<option value="'+esc(a.mac)+'">'+esc(a.ip)+'</option>').join("")+'</select>'+row(btn("saveAdapter","Save adapter"));
  }
  return {stop,async click(act,ref){
    switch(act){
      case "camera":await camera();break;
      case "flip":facing=facing==="environment"?"user":"environment";await camera();break;
      case "broadcast":await broadcast();break;
      case "snapshot":case "scan":await capture(act==="scan");break;
      case "ocr":case "solve":{
        const key=run,v=$("#feed");if(!v?.videoWidth)throw Error("Wait for the camera to start.");
        const c=document.createElement("canvas"),scale=Math.min(1,1550/Math.max(v.videoWidth,v.videoHeight));
        c.width=v.videoWidth*scale;c.height=v.videoHeight*scale;
        c.getContext("2d").drawImage(v,0,0,c.width,c.height);
        const result=await action("analyzePhoto",{image:c.toDataURL("image/jpeg",.82),ocr:act==="ocr",question:$("#photoQuestion").value});
        if(key===run)$("#answerPhoto").textContent=result.text;
        break;
      }
      case "notices":await notices();break;
      case "access":await native.noticeAccess();break;
      case "mirror":await mirror();break;
      case "reply":{
        const text=$("#response"+ref).value.trim();if(!text)throw Error("Type a reply first.");
        await action("noticeReply",{id:incoming[Number(ref)].id,text});message("Confirm the reply on your phone.");break;
      }
      case "network":await network();break;
      case "saveAdapter":localStorage.setItem("jarvis.wake",$("#adapter").value);await network();break;
      case "wake":await native.wake({mac:localStorage.getItem("jarvis.wake")});message("Wake request sent. Wait for Windows, then retry.");break;
      case "switchNetwork":{
        const alt=localStorage.getItem("jarvis.alt");if(!alt)throw Error("Connect the laptop to a mesh VPN first.");
        const old=JN.base;JN.base=alt;localStorage.setItem("jarvis.alt",old);location.reload();break;
      }
      default:return false;
    }
    return true;
  }};
};
