import {_electron as electron} from "playwright";
import {mkdtemp,writeFile,mkdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import http from "node:http";
import {once} from "node:events";

// Exercise the actual local protocol and window lifecycle without claiming a
// system shortcut or delivering a file to a paired device.
const dir=await mkdtemp(path.join(tmpdir(),"jarvis-panel-"));
const fixture=path.join(dir,"test.cjs");
const uploads=[];
const server=http.createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  res.setHeader("Content-Type","application/json");
  if(req.url.startsWith("/api/continuity/file?"))uploads.push(Buffer.concat(chunks));
  res.end(JSON.stringify({now:Date.now(),side:"right",devices:[{id:"fixture",name:"Test phone",online:true}],items:[]}));
});
let app;
try{
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  await writeFile(fixture,[
    'const {app,globalShortcut}=require("electron");',
    'app.setPath("appData",__dirname);',
    'globalShortcut.register=(_,show)=>{global.showPanel=show;return true};',
    'process.argv.push(String(process.ppid),"3000");',
    'require('+JSON.stringify(path.resolve("overlay/continuity-shortcut.cjs"))+')'
  ].join("\n"));
  const env={...process.env,JARVIS_REMOTE_PORT:String(server.address().port)};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({args:[fixture],env,timeout:15000});
  await app.firstWindow({timeout:9000});
  await Promise.all(app.windows().map(w=>w.waitForURL(/\.html$/,{timeout:8000})));
  const p=app.windows().find(w=>w.url().endsWith("/panel.html"));
  p.setDefaultTimeout(6000);
  p.on("pageerror",e=>console.error(e.message));
  p.on("console",m=>{if(m.type()==="error")console.error(m.text().slice(0,170))});
  const show=()=>app.evaluate(()=>global.showPanel());
  await show();
  await p.locator("#drop").waitFor();
  await p.getByText("Test phone",{exact:true}).first().waitFor();
  const pick=p.locator("#more-files");
  for(const word of ["one","two","three"]){
    const file=path.join(dir,word+".txt");
    await writeFile(file,word);
    await pick.setInputFiles(file);
  }
  const draft=p.locator("#draft");
  await draft.getByLabel("Remove two.txt").click();
  await draft.locator('[data-act="shareDraft"]').click();
  await draft.waitFor({state:"hidden"});
  assert.equal(uploads.length,1);
  const bytes=uploads[0],end=bytes.readUInt32BE(0)+4;
  assert.deepEqual(JSON.parse(bytes.subarray(4,end)),[{name:"one.txt",size:3},{name:"three.txt",size:5}]);
  assert.equal(bytes.subarray(end).toString(),"onethree");
  const tree=path.join(dir,"Folder");
  await mkdir(path.join(tree,"Empty"),{recursive:true});
  await writeFile(path.join(tree,"Text.txt"),"dropped");
  const cdp=await p.context().newCDPSession(p);
  const bounds=await p.locator("#drop").boundingBox();
  const folderResponse=p.waitForResponse(r=>r.url().includes("tree=1"));
  for(const type of ["dragEnter","dragOver","drop"]){
    await cdp.send("Input.dispatchDragEvent",{type,x:bounds.x+15,y:bounds.y+15,
      data:{items:[],files:[tree],dragOperationsMask:1}});
  }
  await folderResponse;
  assert.equal(uploads.length,2);
  const payload=uploads.pop(),offset=payload.readUInt32BE()+4;
  const entries=JSON.parse(payload.subarray(4,offset));
  assert.ok(entries.some(e=>e.dir&&e.name==="Folder/Empty"));
  assert.ok(entries.some(e=>!e.dir&&e.name==="Folder/Text.txt"));
  assert.equal(payload.subarray(offset).toString(),"dropped");
  console.log("PASS Explorer directory drop transfers the whole tree including empty folders");
  await p.evaluate(()=>window.jarvisPanel.compactView(true));
  await p.waitForFunction(()=>innerWidth<=350);
  await p.evaluate(()=>window.jarvisPanel.compactView(false));
  await p.waitForFunction(()=>innerWidth>350);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith("/panel.html")).close());
  await p.locator("#drop").waitFor({state:"detached"});
  const start=performance.now();
  await show();
  await p.waitForFunction(()=>!document.hidden,null,{polling:50});
  await p.locator("#drop").waitFor();
  console.log("PASS grouped file bytes, compact view, warm reopen",Math.round(performance.now()-start),"ms");
  const edge=app.windows().find(w=>w.url().endsWith("/edge.html"));
  assert.ok(edge);
  await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith("/edge.html"));
    window.webContents.send("spatial:open",{id:"fixture",side:"right",name:"Test phone"});
    window.showInactive();
  });
  await edge.getByText("Test phone").waitFor({timeout:4000});
  await edge.evaluate(()=>{
    const dataTransfer=new DataTransfer();
    for(const name of ["one","three"])dataTransfer.items.add(new File([name],name+".txt"));
    document.body.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer}));
  });
  await edge.getByText("Sent to Test phone").waitFor({timeout:4000});
  assert.equal(uploads.length,2);assert.deepEqual(uploads[1],bytes);
  console.log("PASS Spatial Drop transfers the same group, with one request");
}finally{
  if(app)await app.evaluate(({app})=>app.exit(0)).catch(()=>{});
  server.close();
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
