const {chromium}=require('../../jarvis/node_modules/playwright'),path=require('path'),{pathToFileURL}=require('url');
(async()=>{const b=await chromium.launch();try{
const p=await b.newPage({viewport:{width:1440,height:810},deviceScaleFactor:.72});p.setDefaultTimeout(3800);
p.on('pageerror',e=>console.error(e));await p.goto(pathToFileURL(path.resolve('../Jarvis Motion Preview.html')).href)
const snap=async(name,t=1100)=>{await p.waitForTimeout(t);await p.screenshot({path:name+'.png'})}
await snap('home',540)
for (const k of ['voice','think','handoff','music','system','mini']){
 await p.click('[data-to='+k+']');await snap(k,k==='handoff'?970:1300)
}
await p.click('#island');await p.waitForTimeout(1200);await p.click('[data-style="1"]');await snap('midnight');await p.click('[data-style="2"]');await snap('solar');
}finally{await b.close()}})()
