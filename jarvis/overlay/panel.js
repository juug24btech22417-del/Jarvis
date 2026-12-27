const panel=window.mountContinuity({
  phone:false,compact:true,localVision:true,unlocked:()=>true,
  compactView:on=>window.jarvisPanel.compactView(on),
  contextHandle:()=>window.jarvisPanel.foregroundTarget(),
  conversation:async()=>{
    const r=await fetch("/api/continuity/action",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"currentChat"})});
    return (await r.json()).messages||[];
  },
  restore:item=>window.open("/restore/"+encodeURIComponent(item.id),"_blank"),
  onClose:()=>window.close()
});
window.jarvisPanel.onOpen(view=>{panel.present();panel.navigate(view)});
window.jarvisPanel.onTarget(handle=>{window.jarvisContextHandle=Number(handle)||0});
window.jarvisPanel.onHide(()=>panel.close(false));
window.addEventListener("jarvis:present",()=>panel.present());
window.addEventListener("pagehide",()=>panel.dispose(),{once:true});

