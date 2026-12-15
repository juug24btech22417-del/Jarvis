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
  check((await files.uniqueFile("week 1.PDF"))?.join("/")==="Documents/Units/Week 1.pdf","viewer title resolves one nested file literally");
  fs.writeFileSync(path.join(root,"Downloads","Week 1.pdf"),pdf);
  check(await files.uniqueFile("Week 1.pdf")===null,"ambiguous viewer title never chooses a file");
  fs.unlinkSync(path.join(root,"Downloads","Week 1.pdf"));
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
  await post("erase",{id:link.id});
  await post("erase",{id:clip.id});
  await p.click('[data-act="send"]');
  await p.click('[data-act="spatial"]');
  await p.locator('[data-act="spatialSide"][data-ref="left"]').click();
  await p.locator('#portal.right').waitFor();
  await p.locator("#edge-files").setInputFiles({name:"Spatial.txt",mimeType:"text/plain",buffer:Buffer.from("across the edge")});
  await p.getByLabel("Spatial.txt").waitFor();
  const where=await p.locator("#parcel").boundingBox();
  await p.mouse.move(where.x+where.width/2,where.y+where.height/2);
  await p.mouse.down();await p.mouse.move(where.x+where.width/2+10,where.y+40);await p.mouse.up();
  check(!fs.existsSync(path.join(inbox,"Spatial.txt")),"short drag cancels Spatial Drop");
  const crossed=p.waitForResponse(r=>r.url().includes("/file?")&&r.url().includes("spatial=1"));
  await p.mouse.move(where.x+where.width/2,where.y+where.height/2);
  await p.mouse.down();await p.mouse.move(p.viewportSize().width-8,where.y+50,{steps:12});await p.mouse.up();
  const spatial=await (await crossed).json();
  check(spatial.spatial==="left"&&fs.readFileSync(path.join(inbox,"Spatial.txt"),"utf8")==="across the edge","phone drag delivers one intact file from the selected edge");
  await post("erase",{id:spatial.id});
  fs.unlinkSync(path.join(inbox,"Spatial.txt"));
  await p.locator('[data-act="spatial"]').waitFor();
  const folderSource=path.join(root,"Downloads","Folder test");
  for(const dir of ["A","B","empty"])fs.mkdirSync(path.join(folderSource,dir),{recursive:true});
  for(const dir of ["A","B"])fs.writeFileSync(path.join(folderSource,dir,"same.txt"),dir);
  fs.writeFileSync(path.join(folderSource,"zero.bin"),"");
  await p.evaluate(()=>Object.defineProperty(window,"showDirectoryPicker",{value:undefined,configurable:true}));
  const chooser=p.waitForEvent("filechooser");
  await p.click('[data-act="addFolder"]');
  await (await chooser).setFiles(folderSource);
  await p.locator("#draft").getByText("Folder test").waitFor();
  const sending=p.waitForResponse(r=>r.url().includes("/file?")&&r.url().includes("tree=1"));
  await p.click('[data-act="shareDraft"]');
  const sentFolder=await (await sending).json();
  check(sentFolder.files===3&&sentFolder.savedAs==="Folder test"&&!sentFolder.tree,"one folder upload with compact history");
  check(["A","B"].every(dir=>fs.readFileSync(path.join(inbox,"Folder test",dir,"same.txt"),"utf8")===dir)&&
    fs.statSync(path.join(inbox,"Folder test","zero.bin")).size===0,"nested duplicate basenames and zero-byte files");
  await post("erase",{id:sentFolder.id});
  const batchInput=p.locator("#file");
  check(await batchInput.evaluate(el=>el.multiple),"picker accepts more than one file");
  const selection=["first","second"].map(name=>({name:name+".txt",mimeType:"text/plain",buffer:Buffer.from(name)}));
  let uploads=0;
  await p.route("**/api/continuity/file?*",r=>{
    if(new URL(r.request().url()).searchParams.get("bundle")==="1" && ++uploads===1){
      const bytes=r.request().postDataBuffer();
      return r.continue({postData:bytes.subarray(0,bytes.length-1)});
    }
    return r.continue();
  });
  await batchInput.setInputFiles(selection);
  await p.locator('[data-act="retryBatch"]').waitFor({timeout:25000});
  check(!selection.some(f=>fs.existsSync(path.join(inbox,f.name))),"truncated batch publishes no partial files");
  await p.locator('[data-act="retryBatch"]').evaluate(button=>{
    button.addEventListener("click",()=>{
      const api=window.JarvisNative, original=api.checkLink;
      window.discoveryRetries=[];
      api.checkLink=async force=>{
        window.discoveryRetries.push(!!force);
        if(!force)throw Object.assign(Error("Looking for your laptop"),{discovery:true});
        api.checkLink=original;
      };
    },{capture:true,once:true});
  });
  await p.click('[data-act="retryBatch"]');
  await p.locator("#batch").filter({hasText:"2 files · Saved"}).waitFor({timeout:25000});
  check(await p.evaluate(()=>JSON.stringify(window.discoveryRetries)==="[false,true]"),"failed discovery forces a fresh lookup before uploading");
  const groups=(await sync()).items.filter(i=>i.kind==="batch");
  check(uploads===2&&groups.length===1&&groups[0].batch.length===2&&groups[0].at,"one request per group and one animation after retry");
  const group=groups[0];
  check(Buffer.concat(selection.map(f=>f.buffer)).equals(Buffer.from(await (await fetch(base+"data?id="+group.id)).arrayBuffer())),"one download contains every file");
  check(selection[1].buffer.equals(Buffer.from(await (await fetch(base+"data?id="+group.id+"&index=1")).arrayBuffer())),"individual download retains the file boundary");
  check(selection.every(f=>fs.readFileSync(path.join(inbox,f.name)).equals(f.buffer)) &&
    !fs.existsSync(path.join(inbox,"first (1).txt")),"group retry preserves bytes without duplicates");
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
  fs.unlinkSync(inbox);
  fs.renameSync(inbox+"-original",inbox);
  const before = new Set((await sync()).devices.map(d => d.id));
  const receiver = await browser.newContext();
  await receiver.request.get(pair()+"?json=1");
  const offline = (await sync()).devices.find(d => !before.has(d.id)).id;
  const note = await (await post("send",{peer:offline,kind:"note",text:"Receive after swipe"})).json();
  const queued = async () => (await (await receiver.request.get(base+"sync?background=1&receive=1")).json()).item;
  let incoming;
  for(let i=0;i<40 && !incoming;i++) {
    incoming=await queued();
    if(!incoming)await new Promise(resolve=>setTimeout(resolve,250));
  }
  check(incoming?.id===note.id && incoming.background && incoming.at>0,"closed phone can claim a queued item");
  check((await queued()).at===incoming.at,"interrupted background delivery retries without replaying animation");
  check(!(await phoneAPI.post(base+"received",{data:{id:note.id}})).ok(),"another phone cannot acknowledge this delivery");
  const receipt=await receiver.request.post(base+"received",{data:{id:note.id}});
  check(receipt.ok() && !(await queued()),"confirmed background delivery leaves the queue");
  const directory=await (await post("action",{action:"openFolder",parts:["Downloads","Folder test"],peer:offline})).json();
  check(directory.kind==="folder"&&directory.files===3&&directory.dirs===4&&!directory.tree,"laptop library preserves empty folders and nested paths");
  const claim=async folders=>(await receiver.request.get(base+"sync?background=1&receive=1&folders="+folders)).json();
  check((await claim(0)).waiting?.id===directory.id,"unconfigured background picker leaves folder queued");
  let received;
  for(let n=0;n<40&&!received;n++){
    received=(await claim(1)).item;
    if(!received)await new Promise(resolve=>setTimeout(resolve,250));
  }
  check(received?.id===directory.id,"configured background receiver claims the folder");
  const dataUrl=base+"data?id="+directory.id;
  check(!(await phoneAPI.get(dataUrl+"&tree=1")).ok(),"other devices cannot read the folder");
  const raw=await (await receiver.request.get(dataUrl+"&tree=1")).body();
  const headerEnd=4+raw.readUInt32BE(0),manifest=JSON.parse(raw.subarray(4,headerEnd));
  check(manifest.length===7&&raw.subarray(headerEnd).toString()==="AB","native folder transport preserves file boundaries");
  const JSZip=(await import("jszip")).default;
  const zip=await JSZip.loadAsync(await (await receiver.request.get(dataUrl)).body());
  check(zip.files["Folder test/empty/"].dir&&await zip.file("Folder test/B/same.txt").async("string")==="B","browser ZIP is readable with empty directories");
  const uploadTree=data=>phoneAPI.post(base+"file?tree=1",{headers:{"Content-Type":"application/octet-stream"},data});
  const copy=await (await uploadTree(raw)).json();
  check(copy.savedAs==="Folder test (1)"&&fs.statSync(path.join(inbox,copy.savedAs,"empty")).isDirectory(),"existing folder untouched and new tree published together");
  check(!(await uploadTree(raw.subarray(0,-1))).ok(),"incomplete tree rejected");
  for(const badName of ["Folder test/../outside","Folder test/CON","Folder test/a","Folder test/C:bad"]){
    const bad=Buffer.from(JSON.stringify([...manifest,{name:badName,dir:true,size:0}]));
    const prefix=Buffer.alloc(4);prefix.writeUInt32BE(bad.length);
    check(!(await uploadTree(Buffer.concat([prefix,bad,raw.subarray(headerEnd)]))).ok(),"reject invalid path "+badName);
  }
  await receiver.close();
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
