// Run from jarvis with node scripts/e2e-air.mjs. No webcam, account or live device needed.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import broker from "../src/lib/os/airHandoff.cjs";

const {airHandoff}=broker;
function checkExpiry() {
  const peer={};
  let now=1e6;
  const call=(side,op,extra={})=>airHandoff(peer,side,{op,key:peer.air?.[side]?.key,...extra},now);
  call("desktop","join",{sending:true,tracking:false});
  assert.equal(call("phone","join").ready,false);
  assert.throws(()=>call("desktop","grab"));
  assert.equal(call("desktop","poll",{tracking:true}).ready,true);
  call("desktop","join",{sending:true});
  call("phone","join");
  const {offer:{id}}=call("desktop","grab",{title:"Test"});
  assert.throws(()=>call("desktop","release",{id}));
  assert.throws(()=>call("phone","release",{id:"other"}));
  assert.throws(()=>call("desktop","claim",{id}));
  for(let i=0;i<4;i++){
    now+=2500;
    call("phone","poll");
    call("desktop","poll");
  }
  assert.throws(()=>call("phone","release",{id}));
  const next=call("desktop","grab").offer.id;
  call("phone","release",{id:next});
  call("desktop","claim",{id:next});
  assert.throws(()=>call("desktop","claim",{id:next}));
  now+=5000;
  assert.throws(()=>call("phone","poll"));
  console.log("PASS release direction, expiry, one claim and lost connection");
}

async function device(browser,peer,side) {
  const p=await browser.newPage();
  p.setDefaultTimeout(6500);
  await p.setContent('<main></main><output></output>');
  await p.addScriptTag({path:"phone-app/air.js"});
  const capturedHandles=[];
  await p.exposeFunction("rpc",(name,input)=>{
    if(name==="airContext"){
      assert.equal(side,"desktop");
      capturedHandles.push(input.handle);
      return {title:"Open.pdf",parts:["Downloads","Open.pdf"],page:2};
    }
    assert.equal(name,"air");
    return airHandoff(peer,side,input);
  });
  await p.evaluate(()=>{
    const $=s=>document.querySelector(s);
    window.sent=[];
    window.stops=0;
    window.ui=window.jarvisAir({
      pane:$("main"), $, tabScreen(){}, peer:()=>({id:"test"}), action:window.rpc,
      message:t=>$("output").textContent=t||"",signal:new AbortController().signal,
      openFile:(parts,page,air)=>window.sent.push([parts,page,air]),
      sendFiles:(files,air)=>window.sent.push(["files",files.map(file=>file.name),air]),
      send:(kind,item)=>window.sent.push([kind,item.text,item.air]),
      options:{contextHandle:()=>window.contextHandle,handEngine:async()=>({watchAirHands(video,emit){
        const timer=setInterval(()=>emit(window.hand),55);
        return ()=>{clearInterval(timer);window.stops++};
      }})}
    });
    window.contextHandle=1111;
    window.ui.show();
  });
  const power=p.locator("#air-power");
  assert.equal(await power.getAttribute("aria-checked"),"false");
  return {
    p, power, capturedHandles, setHandle:value=>p.evaluate(value=>window.contextHandle=value,value),
    hide:()=>p.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      Object.defineProperty(document,"visibilityState",{configurable:true,value:"hidden"});
    }),
    show:()=>p.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:false});
      Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
    }),
    phase:name=>p.locator('#air-panel[data-phase="'+name+'"]').waitFor(),
    pose:name=>p.evaluate(name=>{
      const point=(x,y)=>({x,y});
      const hand=[point(.5,.85),point(.39,.77),point(.31,.66),point(.26,.61),
        name==="palm"?point(.08,.46):name==="thumb"?point(.17,.18):point(.35,.55)];
      for(let i=0;i<4;i++){
        const x=.3+.13*i;
        hand.push(point(x,.53),point(x,.4),point(x,.3),point(x,name==="palm"?.16:.66));
      }
      window.hand=hand;
    },name)
  };
}

async function handoff(browser,direction,context=false) {
  const peer={};
  const src=await device(browser,peer,direction);
  const dst=await device(browser,peer,direction==="phone"?"desktop":"phone");
  await src.p.selectOption("#air-source",context?"context":"text");
  if(!context)await src.p.fill("#air-text","handoff test");
  await src.p.locator("#air-quick").uncheck(); // Exercise the optional two-camera flow.
  await dst.p.selectOption("#air-source","receive");
  await dst.power.click();
  await dst.phase("waiting");
  await src.power.click();
  await src.phase("palm");
  await src.pose("palm");
  await src.phase("grab");
  await src.pose("thumb");
  await src.p.waitForTimeout(650); // Hold an incorrect pose beyond the 300 ms gate.
  assert.equal(await src.p.getAttribute("#air-panel","data-phase"),"grab");
  await src.pose("fist");
  await src.phase("carrying");
  await dst.phase("catch");
  await dst.pose("palm");
  await dst.p.waitForTimeout(650); // An open palm alone must never release a file.
  assert.equal(await dst.p.getAttribute("#air-panel","data-phase"),"catch");
  await dst.pose("fist");
  await dst.phase("open");
  assert.deepEqual(await src.p.evaluate(()=>window.sent),[]);
  await dst.pose("palm");
  await src.p.waitForFunction(()=>window.sent.length);
  assert.deepEqual(await src.p.evaluate(()=>window.sent),context?[[["Downloads","Open.pdf"],2,true]]:[["note","handoff test",true]]);
  for(const {p,power} of [src,dst]){
    assert.equal(await power.getAttribute("aria-checked"),"true");
    assert.equal(await p.evaluate(()=>window.stops),0);
    await power.click();
    assert.equal(await power.getAttribute("aria-checked"),"false");
    assert.equal(await p.evaluate(()=>window.stops),1);
    assert.equal(await p.textContent("output"),"");
    await p.close();
  }
  console.log("PASS simulated gestures from "+direction+(context?" using active PDF":"")+", delivery and camera stays on until turn off");
}
async function quickSend(browser,kind,background=false){
  const src=await device(browser,{},"desktop");
  if(kind==="files"){
    await src.p.locator("#air-files").setInputFiles([
      {name:"first.txt",mimeType:"text/plain",buffer:Buffer.from("first")},
      {name:"second.txt",mimeType:"text/plain",buffer:Buffer.from("second")}
    ]);
  }else await src.p.selectOption("#air-source","context");
  await src.power.click();
  await src.phase("palm");
  await src.pose("palm");
  await src.phase("grab");
  if(kind==="context"){
    await src.setHandle(2222); // The user switched from the original page after opening Continuity.
    if(background)await src.hide();
  }
  const fistAt=Date.now();
  await src.pose("fist");
  await src.p.waitForFunction(()=>window.sent.length);
  assert.ok(Date.now()-fistAt<850,"Quick Send should not require a long fist hold");
  const expected=kind==="files"?[["files",["first.txt","second.txt"],true]]:[[["Downloads","Open.pdf"],2,true]];
  assert.deepEqual(await src.p.evaluate(()=>window.sent),expected);
  if(kind==="context")assert.deepEqual(src.capturedHandles,[2222]);
  if(background)await src.show();
  assert.equal(await src.power.getAttribute("aria-checked"),"true");
  assert.equal(await src.p.evaluate(()=>window.stops),0);
  await src.power.click();
  assert.equal(await src.power.getAttribute("aria-checked"),"false");
  assert.equal(await src.p.evaluate(()=>window.stops),1);
  await src.p.close();
  console.log("PASS one-camera Quick Send from "+(kind==="files"?"two selected files":"the active PDF")+"; stays on until turned off");
}
async function passage(browser){
  const p=await browser.newPage();
  await p.addScriptTag({path:"phone-app/passage.js"});
  for(const reducedMotion of ["reduce","no-preference"]){
    await p.emulateMedia({reducedMotion});
    for(const outgoing of [true,false]){
      const result=await p.evaluate(outgoing=>{
        let draw,done=0;
        const original=requestAnimationFrame;
        window.requestAnimationFrame=fn=>{draw=fn};
        try{
          window.jarvisPassage({air:true,kind:"batch",outgoing,at:0,complete:()=>done++});
          const label=document.body.textContent;
          for(const time of [10,630,1240,1470,2310,2939])draw(time);
          const visible=document.querySelectorAll("canvas").length;
          draw(2950);
          return [label,visible,done,document.querySelectorAll("canvas").length];
        }finally{window.requestAnimationFrame=original}
      },outgoing);
      assert.deepEqual(result,[(outgoing?"Sending":"Receiving")+" through Air Handoff",1,1,0]);
    }
  }
  await p.evaluate(()=>{
    const shade=document.body.appendChild(document.createElement("section"));
    shade.id="shade";
    window.jarvisPalm(shade,false);
  });
  await p.waitForFunction(()=>document.querySelector("#shade").style.transform.startsWith("scale(0.8"));
  await p.waitForFunction(()=>!document.querySelector("canvas")&&!document.querySelector("#shade").style.transform);
  await p.close();
  console.log("PASS palm recoil, both Air animations, reduced motion and cleanup");
}
async function recovery(browser){
  const peer={};
  const {p,power,phase}=await device(browser,peer,"desktop");
  await p.evaluate(()=>{
    window.ui.leave();
    const $=s=>document.querySelector(s);
    let fail=true;
    window.ui=window.jarvisAir({
      pane:$("main"), $, tabScreen(){}, peer:()=>({id:"test"}), action:window.rpc,
      message(){},signal:new AbortController().signal,
      options:{handEngine:async()=>({watchAirHands(video,emit,error){
        if(fail){
          fail=false;
          queueMicrotask(()=>error("TimeoutError: Camera startup timed out"));
          return ()=>{};
        }
        const t=setInterval(()=>emit(null),55);
        return ()=>clearInterval(t);
      }})}
    });
    window.ui.show();
  });
  await power.click();
  await p.locator("#air-help").filter({hasText:"Repair Jarvis Camera.cmd"}).waitFor();
  assert.equal(await power.textContent(),"Retry");
  assert.equal(await power.getAttribute("aria-checked"),"false");
  await power.click();
  await phase("palm");
  await power.click();
  assert.equal(await power.textContent(),"Turn on");
  await p.close();
  console.log("PASS camera timeout, actionable guidance and retry");
}
async function singleFile(browser,spatial=""){
  const p=await browser.newPage();
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const bytes="one shared file";
  await p.route("http://localhost/**",route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/api/continuity/sync"){
      const now=Date.now();
      return route.fulfill({json:{now,host:"Test PC",devices:[{id:"test",online:true}],items:[
        {id:"arrival",peer:"test",kind:"file",title:"check.txt",time:now,at:now,from:"desktop",air:!spatial,spatial,size:bytes.length}
      ]}});
    }
    if(path==="/continuity.css")return route.fulfill({path:"phone-app/continuity.css",contentType:"text/css"});
    return route.fulfill({contentType:"text/html",body:"<body></body>"});
  });
  await p.goto("http://localhost/");
  for(const name of ["passage","air","continuity"])await p.addScriptTag({path:"phone-app/"+name+".js"});
  await p.evaluate(text=>{
    window.saved=[];
    window.JarvisNative={url:s=>s,headers:()=>({}),vibrate(){}};
    window.jarvisBridges=()=>({stop(){}});
    window.Capacitor={
      Plugins:{Continuity:{addListener(){},status:async()=>({model:"Test"}),download:async info=>{
        window.saved.push([info.name,info.batch]);
        return {uri:"content://media/test"};
      }}},
      convertFileSrc:()=>URL.createObjectURL(new Blob([text]))
    };
    window.panel=window.mountContinuity({phone:true,unlocked:()=>true,conversation:()=>[]});
    window.panel.open();
  },bytes);
  await p.locator("#pane pre").filter({hasText:bytes}).waitFor();
  await p.locator("#status").filter({hasText:"Saved in Downloads"}).waitFor();
  assert.deepEqual(await p.evaluate(()=>window.saved),[["check.txt",true]]);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log("PASS single "+(spatial?"Spatial Drop":"Air")+" file saved once and previewed from local copy (mock native storage)");
}
checkExpiry();
const browser=await chromium.launch();
try{
  await passage(browser);
  await recovery(browser);
  await singleFile(browser);
  await singleFile(browser,"right");
  await quickSend(browser,"context");
  await quickSend(browser,"context",true);
  await quickSend(browser,"files");
  for(const side of ["phone","desktop"])await handoff(browser,side);
  await handoff(browser,"desktop",true);
}finally{await browser.close()}
