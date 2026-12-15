// Use the real paired web UI and socket. Keep every desktop input synthetic.
import {chromium} from "playwright";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
process.env.JARVIS_REMOTE_PORT="3396";
process.env.JARVIS_REMOTE_DEVICE_FILE=path.join(os.tmpdir(),randomUUID()+".json");
const {default:input}=await import("../src/lib/os/input.cjs");
const events=[];
for(const kind of ["moveMouse","moveMouseRelative","mouseDown","mouseUp","clickMouse","scrollWheel"])
  input[kind]=(...args)=>{events.push({kind,args});return {}};
const {default:broker}=await import("../src/lib/os/remoteBroker.cjs");
const browser=await chromium.launch();
try {
  assert.ok(await broker.startBroker());
  const p=await browser.newPage({viewport:{width:412,height:900}});
  p.setDefaultTimeout(6500);
  p.on("pageerror",err=>console.error(err.message));
  await p.addInitScript(()=>{
    const send=WebSocket.prototype.send;
    window.opens=0;
    WebSocket.prototype.send=function(data){
      const msg=JSON.parse(data);
      if(msg.ticket){window.ws=this;window.opens++}
      if(msg.op==="move" && window.delayMove){
        window.delayMove=false;
        const socket=this;
        setTimeout(()=>{if(socket.readyState===1)send.call(socket,data)},340);
        return;
      }
      if(window.skipHold && msg.op==="hold")return;
      send.call(this,data);
    };
  });
  const url=new URL(broker.pairingUrl());url.hostname="127.0.0.1";
  await p.goto(url.href);
  await p.click("#gate-btn");await p.fill("#pin","2468");await p.press("#pin","Enter");
  await p.waitForFunction(()=>document.querySelector("#link").textContent==="Connected");
  await p.click("#menu");await p.click('[data-tab="touch"]');
  const ready=async(n)=>p.waitForFunction(n=>window.opens>=n && window.ws.readyState===1 &&
      document.querySelector("#pad .pad-hint b").textContent.startsWith("Slide"),n);
  await ready(1);
  const pad=p.locator("#pad");await pad.waitFor();
  await p.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
  const rect=await pad.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  const swipe=async()=>{await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+35,y);await p.mouse.up()};
  await swipe();await wait(120);
  assert.equal(events.length,1);assert.equal(events[0].kind,"moveMouseRelative");
  console.log("PASS paired cursor movement");
  await p.mouse.move(x,y);await p.mouse.down();
  await p.evaluate(()=>window.ws.close());
  await p.waitForFunction(()=>window.ws.readyState>1);
  await p.mouse.move(x+20,y);
  await ready(2);
  await p.mouse.move(x+50,y);await p.mouse.up();await wait(120);
  assert.equal(events.length,1);
  console.log("PASS disconnected touch is discarded through reconnection");
  await p.evaluate(()=>window.delayMove=true);
  await swipe(); await ready(3);
  assert.equal(events.length,1);
  console.log("PASS broker rejected delayed input");
  await swipe();await wait(120);
  assert.equal(events.length,2);
  console.log("PASS new gesture moves after reconnect");
  await p.click("#drag");await wait(100);
  assert.equal(events.at(-1).kind,"mouseDown");
  await p.evaluate(()=>window.skipHold=true);
  await wait(850);
  assert.equal(events.at(-1).kind,"mouseUp");
  console.log("PASS drag automatically released after missing keepalives");
} catch(e){console.error(e);process.exitCode=1}
finally{
  await browser.close();
  fs.rmSync(process.env.JARVIS_REMOTE_DEVICE_FILE,{force:true});
  process.exit(process.exitCode||0);
}
