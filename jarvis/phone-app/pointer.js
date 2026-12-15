// Input is disposable. Only the channel handshake may wait for discovery.
// Nothing here queues a gesture, retries a movement, or replays a click.
window.createPointerChannel = function ({ JN, api, wanted, reset, status }) {
  let socket, connecting=false, generation=0, retryAt=0, tick=0, seq=0, ack=0;
  let pulseAt=0, lastSent=0, holding=false, enabled=false, timer;
  const now=()=>performance.now();

  function stop() {
    generation++;
    connecting=false;
    tick=seq=ack=pulseAt=lastSent=0;
    holding=false;
    const old=socket;
    socket=null;
    if(old)old.close();
    reset();
    status(false);
    retryAt=now()+250;
  }

  async function connect(){
    const gen=++generation;
    connecting=true;
    try {
      const {ticket}=await api("/api/pc/pointer",{});
      if(gen!==generation || !enabled || !wanted())return;
      const url=new URL("/pointer",JN.base || location.origin);
      url.protocol=url.protocol==="https:"?"wss:":"ws:";
      const ws=socket=new WebSocket(url);
      pulseAt=now();
      ws.onopen=()=>{if(socket===ws)ws.send(JSON.stringify({ticket}))};
      ws.onerror=ws.onclose=()=>{if(socket===ws)stop()};
      ws.onmessage=e=>{
        if(socket!==ws)return;
        if(tick && now()-pulseAt>180)return stop();
        let msg;
        try {msg=JSON.parse(e.data)}catch{return stop()}
        if(!Number.isInteger(msg.tick)||msg.tick<=tick||!Number.isInteger(msg.ack))return stop();
        if(!tick)status(true);
        tick=msg.tick;ack=msg.ack;pulseAt=now();
      };
    } catch {
      if(gen===generation){stop();retryAt=now()+1200}
    } finally {if(gen===generation)connecting=false}
  }
  function ready(){
    if(!enabled || !wanted() || !tick || socket?.readyState!==WebSocket.OPEN)return false;
    if(now()-pulseAt>180 || socket.bufferedAmount>1024 || seq-ack>=12){
      stop();
      return false;
    }
    return true;
  }
  function send(op,data={}){
    if(!ready())return false;
    // Discard motion as soon as the transport is busy. A finger sample
    // arriving later will have its own delta measured from the last sample.
    if((op==="move"||op==="point"||op==="scroll") && (socket.bufferedAmount>256 || seq-ack>=8))return false;
    try {socket.send(JSON.stringify({...data,op,tick,seq:++seq}))}
    catch {stop();return false}
    lastSent=now();
    if(op==="down")holding=true;
    if(op==="up")holding=false;
    return true;
  }
  function maintain(){
    if(!enabled || !wanted()){
      if(socket||connecting)stop();
      return;
    }
    if(!socket){
      if(!connecting && now()>=retryAt)connect();
    } else if(!tick){
      if(now()-pulseAt>3000)stop();
    } else if(ready() && now()-lastSent>(holding?140:650))send(holding?"hold":"ping");
  }
  function enable(value){
    if(value!==enabled){
      enabled=value;
      clearInterval(timer);
      if(!enabled)return stop();
      status(false);
      retryAt=0;
      timer=setInterval(maintain,70);
    }
    maintain();
  }
  window.addEventListener("offline",stop);
  window.addEventListener("jarvis:reconnected",stop);
  window.addEventListener("pagehide",()=>enable(false));
  return { enable, ready, send, stop, generation:()=>generation };
};
