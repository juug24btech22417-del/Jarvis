// Run from jarvis with node scripts/e2e-continuity.mjs. Uses a separate pairing
// store, temporary libraries, two Android-sized browser sessions and no OS actions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium, devices } from "playwright";
const root=fs.mkdtempSync(path.join(os.tmpdir(),"jarvis-continuity-"));
Object.assign(process.env,{JARVIS_REMOTE_PORT:"3399",JARVIS_LIBRARY_ROOT:root,
  JARVIS_REMOTE_DEVICE_FILE:path.join(root,"devices.json"),JARVIS_NO_HANDOFF_WINDOW:"1"});
const {default:broker}=await import("../src/lib/os/remoteBroker.cjs");
const {default:remote}=await import("../src/lib/os/remoteFiles.cjs");
const base="http://127.0.0.1:3399/api/continuity/";
const browser=await chromium.launch();
const post=(op,body)=>fetch(base+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const sync=async()=> (await fetch(base+"sync")).json();
let passed=0;
const check=(condition,label)=>{assert.ok(condition,label);console.log("PASS",label);passed++};
const pair=()=>{const url=new URL(broker.pairingUrl());url.hostname="127.0.0.1";return url.href};
let p;
try{
  assert(await broker.startBroker());
  fs.mkdirSync(path.join(root,"Downloads"));
  fs.mkdirSync(path.join(root,"Documents","Units"),{recursive:true});
  const source=await browser.newPage();
  await source.setContent('<p>First page</p><p style="break-before:page">Second page</p>');
  const pdf=await source.pdf();
  await source.close();
  fs.writeFileSync(path.join(root,"Downloads","Unit 3.pdf"),pdf);
  fs.writeFileSync(path.join(root,"Downloads","Unit 4.pdf"),pdf);
  const future=new Date(Date.now()+5000);
  fs.utimesSync(path.join(root,"Downloads","Unit 4.pdf"),future,future);
  fs.writeFileSync(path.join(root,"Documents","Units","Week 1.pdf"),pdf);
  fs.writeFileSync(path.join(root,"Downloads",".env"),"hidden");
  const files=remote.create(root);
  for(const text of ["get the latest downloaded pdf and open it from my phone","show me the PDF I just downloaded","please open my most recently downloaded P.D.F."]){
    const q=remote.intent(text);
    check(q?.kind==="pdf"&&q.newest&&(await files.newest(q.kind,q.folder))[1]==="Unit 4.pdf",text);
  }
  check(!remote.intent("open Spotify and play Channa Mereya"),"regular commands pass through");
  const named=remote.intent("Open my latest Unit 3 PDF on my phone");
  check((await files.newest(named.kind,named.folder,named.query))[1]==="Unit 3.pdf","named newest request respects the subject");
  await assert.rejects(files.resolve(["Downloads","..","devices.json"]));
  await assert.rejects(files.resolve(["Downloads",".env"]));
  check((await files.list(["Downloads"])).entries.length===2,"path traversal and hidden files blocked");
  p=await browser.newPage({...devices["Pixel 7"]});
  p.setDefaultTimeout(12000);
  p.on("pageerror",err=>console.error(err.message));
  await p.goto(pair());
  await p.click("#gate-btn");await p.fill("#pin","2468");await p.press("#pin","Enter");
  await p.locator("#gate.on").waitFor({state:"hidden"});
  await p.waitForFunction(()=>document.querySelector("#link").textContent==="Connected");
  const peer=(await sync()).devices[0].id;
  const inbox=path.join(root,"Desktop","Jarvis files");
  await p.fill("#say","Jarvis, get the latest downloaded PDF and open it from my phone");
  await p.click("#send");
  const reader=p.locator("#page");
  await reader.waitFor({timeout:20000});
  await p.locator("#page[width]").waitFor();
  check(await p.locator("#pane h2").textContent()==="Unit 4.pdf" && await reader.evaluate(c=>c.width>500),"newest PDF opens automatically");
  await p.click('[data-act="nextPage"]');
  check(await p.locator("#pageNo").inputValue()==="2","PDF reader turns pages");
  await p.click('[data-act="return"]');
  await p.locator('[data-act="read"]').first().waitFor();
  const item=(await sync()).items[0];
  check(item.page===2&&item.from==="phone","PDF handoff preserves current page");
  check(item.savedAs==="Unit 4.pdf" && pdf.equals(fs.readFileSync(path.join(inbox,item.savedAs))),"returning a PDF writes an independent copy to Jarvis files");
  check(pdf.equals(Buffer.from(await (await fetch(base+"data?id="+item.id)).arrayBuffer())),"file bytes survive round trip");
  const other=await browser.newContext();
  await other.request.get(pair()+"?json=1");
  check(!(await other.request.get(base+"data?id="+item.id)).ok(),"second phone cannot read a different pair's transfer");
  await other.close();
  await p.click('[data-act="close"]');
  await p.fill("#say","Find my Unit PDF");await p.click("#send");
  await p.locator('[data-act="browse"]').nth(1).waitFor();
  const matches=p.locator('[data-act="browse"]');
  check(await matches.count()===3 && await matches.filter({hasText:"Jarvis files"}).count()===1 &&
    await matches.filter({hasText:"Downloads"}).count()===2,"ambiguous names include the source folder of each copy");
  await p.fill("#find","Week 1");await p.press("#find","Enter");
  await p.locator('[data-act="browse"]').filter({hasText:"Week 1.pdf"}).waitFor();
  check(true,"recursive search finds a nested document");
  const link=await (await post("send",{kind:"link",text:"https://youtu.be/example",seconds:123,peer})).json();
  check((await (await fetch(base+"data?id="+link.id)).json()).text.endsWith("?t=123s"),"YouTube resume offset");
  check(!(await post("send",{kind:"link",text:"file:///C:/secret",peer})).ok,"reject non-web links");
  const clip=await (await post("send",{kind:"clip",text:"   test\n",peer})).json();
  check((await (await fetch(base+"data?id="+clip.id)).json()).text==="   test\n","clipboard preserves whitespace");
  const upload=await fetch(base+"file?name=Test.pdf&peer="+peer,{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:pdf});
  const uploaded=await upload.json();
  check(upload.ok&&uploaded.size===pdf.length&&uploaded.from==="desktop","Jarvis Drop accepts a streamed file");
  await post("erase",{id:uploaded.id});
  check(!(await fetch(base+"data?id="+uploaded.id)).ok,"removed transfer is unavailable");
  check(fs.readdirSync(inbox).length===1,"desktop sends do not create inbox copies");
  const phoneAPI=p.context().request;
  const fileFromPhone=async(name,bytes)=>phoneAPI.post(base+"file?name="+encodeURIComponent(name),{
    headers:{"Content-Type":"application/octet-stream"},data:bytes
  });
  const original=Buffer.from("Incoming from a paired phone");
  const drop=await (await fileFromPhone("../../Unit 4.pdf",original)).json();
  check(drop.savedAs==="Unit 4 (1).pdf" && !fs.existsSync(path.join(root,"Unit 4.pdf")),"duplicate names and directory components are handled safely");
  check(pdf.equals(fs.readFileSync(path.join(inbox,"Unit 4.pdf"))),"original file remains unmodified");
  await post("erase",{id:drop.id});
  check(original.equals(fs.readFileSync(path.join(inbox,drop.savedAs))),"deleting transfer history keeps received bytes");
  const reserved=await (await fileFromPhone("CON.txt",original)).json();
  check(reserved.savedAs==="_CON.txt","Windows device names are escaped");
  const transfer=await (await phoneAPI.post(base+"send",{data:{kind:"note",text:"A shared note"}})).json();
  check(fs.readFileSync(path.join(inbox,transfer.savedAs),"utf8")==="A shared note","explicit text handoff is saved as readable text");
  check(!fs.readdirSync(inbox).some(name=>name.endsWith(".part")),"no partial files remain");
  fs.renameSync(inbox,inbox+"-original");
  fs.writeFileSync(inbox,"not a directory");
  const failed=await fileFromPhone("unavailable.txt",original);
  check(!failed.ok() && (await failed.json()).error.includes("Jarvis files"),"unavailable folder surfaces a useful error");
  check(!(await sync()).items.some(i=>i.title==="unavailable.txt"),"failed saves do not claim delivery");
  console.log(passed+" continuity checks passed");
}catch(e){
  console.error(e.message);
  if(p&&!p.isClosed())console.error(await p.locator("#status").first().textContent({timeout:1500}).catch(()=>""));
  process.exitCode=1;
}finally{
  await browser.close();
  for(const entry of (await sync().catch(()=>({items:[]}))).items)await post("erase",{id:entry.id});
  fs.rmSync(root,{recursive:true,force:true});
  process.exit(process.exitCode||0);
}
