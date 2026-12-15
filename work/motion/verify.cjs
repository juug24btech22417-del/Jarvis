const {chromium}=require('../../jarvis/node_modules/playwright'),path=require('path'),{pathToFileURL}=require('url'),assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch();try{
const p=await b.newPage({viewport:{width:1536,height:818},deviceScaleFactor:.7});p.setDefaultTimeout(6000);
let errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(r.url().startsWith('http'))errors.push('Network request')});
await p.goto(pathToFileURL(path.resolve('../Jarvis Motion Preview.html')).href)
await p.waitForTimeout(450);await p.screenshot({path:'desktop.png'});
await p.click('#tour');
for(const name of ['voice','think','handoff','music','system','mini','home']){
  await p.waitForFunction(n=>n==='mini'?document.body.classList.contains('mini'):document.body.dataset.scene===n&&!document.body.classList.contains('mini'),name,{timeout:9200});
  console.log('PASS tour',name);
  if(name==='handoff')await p.getByText('Consider it delivered.').waitFor();
}
await p.click('#tour');await p.click('[data-to=music]');
assert(!await p.evaluate(()=>touring));
await p.click('#pause');await p.click('#next');assert.equal(await p.textContent('.player h2'),'Iktara');
await p.click('#prev');assert.equal(await p.textContent('.player h2'),'Channa Mereya');
await p.click('[data-to=mini]');await p.click('#island');await p.waitForTimeout(900);
await p.click('#weather');await p.click('#sound');await p.click('#sound');await p.click('#weather');await p.click('#weather');await p.click('#weather');
await p.click('[data-to=handoff]');await p.waitForTimeout(650);await p.click('[data-to=home]');
for (const [width,height] of [[1920,1080],[1280,637],[950,590],[390,844]]){
  await p.setViewportSize({width,height});await p.waitForTimeout(780);
  const ok=await p.evaluate(()=>[...document.querySelectorAll('button')].filter(b=>!b.closest('.scene')&&b.offsetWidth).every(b=>{const box=b.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth+1&&box.bottom<innerHeight+1&&b.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))}));
  if(!ok)console.log('layout check',width,height);
  assert(ok);
  assert(await p.evaluate(()=>{const c=document.querySelector('#core');return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(n=>n>50)}),'reactor frame after resize');
  await p.screenshot({path:'size'+width+'.png'})
}
assert.deepEqual(errors,[]);console.log('PASS clickable media, weather, sounds, island, interrupt and replay, no external requests or script errors')
}finally{await b.close()}})()
