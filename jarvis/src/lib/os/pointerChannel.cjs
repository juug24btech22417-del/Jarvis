// Short-lived, single-use tickets keep the phone credential out of WebSocket
// URLs and bind a control channel to a currently paired remote.
const { WebSocketServer, WebSocket } = require("ws");
const { randomBytes } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const lifetime = 220;
const ticketTTL = 4500;
function mount(app, { input, devices, origins, bounds }) {
  const tickets = new Map(), active = new Map();
  const paired = id => id && [...devices.values()].some(d=>d.id===id && d.scope==="remote");
  app.post("/api/pc/pointer", (req, res) => {
    if (!paired(req.remoteId)) return res.sendStatus(403);
    const ticket = randomBytes(24).toString("hex");
    tickets.set(ticket, {id:req.remoteId, expires:performance.now()+ticketTTL});
    setTimeout(()=>tickets.delete(ticket),ticketTTL).unref();
    res.json({success:true,ticket});
  });

  const wss = new WebSocketServer({noServer:true,maxPayload:512,perMessageDeflate:false});
  function attach(server) {
    server.on("upgrade", (req, socket, head) => {
      if (String(req.url || "").split("?")[0] === "/ws/relay") return;
      const origin=req.headers.origin;
      if (req.url!=="/pointer" || (!origins.has(origin) && origin!=="http://"+req.headers.host)) {
        socket.destroy();return;
      }
      socket.setNoDelay(true);
      wss.handleUpgrade(req,socket,head,channel);
    });
    server.once("close",()=>{for(const ws of wss.clients)ws.terminate()});
  }

  function channel(ws) {
    let id, lastSeq=0, held=false, lastHold=0, lastAck=performance.now(), tick=0;
    // The phone echoes a recent server tick with each input. Both timestamps
    // are measured here, so clock skew or TCP retransmission cannot revive old input.
    const issued = new Map();
    function release() {
      if(!held)return;
      held=false;
      try { input.mouseUp("left"); } catch {}
    }
    function close() {
      clearInterval(timer);
      release();
      if(id && active.get(id)===close)active.delete(id);
      ws.terminate();
    }
    function pulse() {
      const now=performance.now();
      if (held && now-lastHold>600) return close();
      if(ws.readyState!==WebSocket.OPEN || now-lastAck>2500 || (id && !paired(id))) return close();
      if(!id || ws.bufferedAmount>512)return;
      for(const [k,t] of issued)if(now-t>=lifetime)issued.delete(k);
      issued.set(++tick,now);
      ws.send(JSON.stringify({tick,ack:lastSeq}));
    }
    const timer=setInterval(pulse,60);
    timer.unref();
    ws.on("error",close);
    ws.on("close",close);
    ws.on("message",(raw,binary)=>{
      if(binary)return close();
      let m;
      try { m=JSON.parse(raw.toString()); } catch { return close(); }
      if(!m || typeof m!=="object")return close();
      if(!id){
        const auth=tickets.get(m.ticket);
        tickets.delete(m.ticket);
        if(!auth || auth.expires<performance.now() || !paired(auth.id))return close();
        id=auth.id;
        active.get(id)?.();
        active.set(id,close);
        lastAck=performance.now();
        return pulse();
      }
      if(active.get(id)!==close || !paired(id))return close();
      const sent=issued.get(m.tick),now=performance.now();
      if(sent===undefined || now-sent>=lifetime || !Number.isSafeInteger(m.seq) || m.seq<=lastSeq)
        return close();
      lastAck=now;
      lastSeq=m.seq;
      const finite=n=>Number.isFinite(n) && Math.abs(n)<=4096;
      try {
        switch(m.op) {
          case "ping": return;
          case "hold":
            if(!held)return close();
            lastHold=now;return;
          case "move":
            if(!finite(m.dx)||!finite(m.dy))return close();
            input.moveMouseRelative(m.dx,m.dy);break;
          case "scroll":
            if(!finite(m.dy))return close();
            input.scrollWheel(m.dy,0);break;
          case "point":
          case "tap": {
            if(!finite(m.nx)||!finite(m.ny)||m.nx<0||m.nx>1||m.ny<0||m.ny>1)return close();
            let area;
            if(m.session)area=bounds(id,m.session);
            else {
              const s=input.getMouseState();
              area={x:0,y:0,width:s.screenWidth,height:s.screenHeight};
            }
            input.moveMouse(area.x+Math.round(m.nx*(area.width-1)),area.y+Math.round(m.ny*(area.height-1)));
            if(m.op==="tap")input.clickMouse("left");
            break;
          }
          case "click": input.clickMouse(m.button==="right"?"right":"left");break;
          case "down":
            if(!held)input.mouseDown("left");
            held=true;lastHold=now;break;
          case "up": release();break;
          default: return close();
        }
      } catch { return close(); }
      pulse();
    });
  }
  return {attach};
}
module.exports={mount};
