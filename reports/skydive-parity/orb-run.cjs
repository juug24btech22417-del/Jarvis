const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
const observedVolume=()=>Number(require('child_process').execFileSync('node.exe',['-e',"console.log(require('./src/lib/os/volume.cjs').readLevel())"],{windowsHide:true,timeout:5000,encoding:'utf8'}).trim())
const run=process.env.PARITY_RUN||'baseline',dir=process.env.PARITY_OUT;
const sleep=n=>new Promise(r=>setTimeout(r,n));
const out=path.join(dir,run+'-raw.json');
if(fs.existsSync(out))throw Error('Preserve prior evidence')
app.setPath('userData',path.join(process.cwd(),'fixture-profile'));
app.commandLine.appendSwitch('autoplay-policy','user-gesture-required');
const voiceCase=run.match(/^audio-(music|art|select|wake|control|risk)-/)
if(voiceCase){
  // Substitute only the audio source. The UI, VAD, recognizer, IPC, submission and tools run normally.
  const cp=require('node:child_process'),start=cp.spawn
  const sample=path.join(process.env.LOCALAPPDATA,'Jarvis','Voice',voiceCase[1]+'.wav')
  if(!fs.existsSync(sample))throw Error('No speech fixture')
  cp.spawn=function(file,args,options){
    if(args?.some(a=>String(a).endsWith('orb-listen.ps1')))throw Error('No physical microphone in this test')
    if(args?.some(a=>String(a).endsWith('orb-speech.py')))args=[...args,'--wav',sample]
    return start.call(this,file,args,options)
  }
}
require('./overlay/orb.js')
const wait=async(fn,max=12000)=>{const start=Date.now();do{const value=await fn();if(value)return value;await sleep(40)}while(Date.now()-start<max);throw Error("Timed out waiting for UI")};
async function main(){
  const cases=JSON.parse(fs.readFileSync(path.join(dir,(process.env.PARITY_CASES||run)+'.json'),'utf8'))
  const rows=[]
  const win=await wait(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/orb')),45000)
  const wc=win.webContents,js=code=>wc.executeJavaScript(code)
  const input="main.orb-surface form input[placeholder*='Ask']";
  const coords=sel=>js("(()=>{const el=document.querySelector("+JSON.stringify(sel)+");if(!el)return null;const b=el.getBoundingClientRect();return b.width>0&&b.height>0?{x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)}:null})()")
  const click=async sel=>{
    const point=await wait(()=>coords(sel),10000);
    for(const type of ['mouseMove','mouseDown','mouseUp'])wc.sendInputEvent({type,...point,button:'left',clickCount:1})
  };
  await wait(async()=>await coords(input)||await coords('.island-glass canvas'),30000);
  console.log('ready',win.isVisible(),win.getBounds());
  if(run.startsWith("restore-fixture-")){
    if(process.env.JARVIS_ORB_SERVER!=="http://127.0.0.1:3046")throw Error("Isolated server required")
    const folder=path.join(require('os').homedir(),'Desktop','Marigold 7215')
    const results=[]
    win.focus();wc.focus()
    await click('.island-glass canvas')
    for(const name of ['current.txt','Spare-328.txt']){
      const file=path.join(folder,name)
      if(fs.existsSync(file))throw Error("Already present")
      const label='Deleted '+name
      const selected=await wait(()=>js(`(()=>{
        const select=document.querySelector('select[aria-label="Choose an action to undo"]')
        const option=select&&Array.from(select.options).find(o=>o.text.startsWith(${JSON.stringify(label+' · ')}))
        if(!option)return false
        select.value=option.value
        select.dispatchEvent(new Event("change",{bubbles:true}))
        return true
      })()`),5000)
      await wait(()=>js("document.querySelector('[data-orb-undo]')?.title==="+JSON.stringify("Undo: "+label)),2000)
      await click('[data-orb-undo]')
      await wait(()=>fs.existsSync(file),5500)
      results.push({selected,name,sha256:require("crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex"),otherPresent:fs.existsSync(path.join(folder,'Spare-328.txt'))})
      fs.writeFileSync(out,JSON.stringify(results,null,2))
    }
    return
  }
  if(run.startsWith("composer-")){
    const attempts=[]
    win.focus();wc.focus()
    for(let cycle=0;cycle<6;cycle++){
      const start=Date.now()
      try{
        await click('.island-glass canvas')
        await wait(async()=>await coords(input)&&await js("document.activeElement===document.querySelector("+JSON.stringify(input)+")"),2500)
        const ms=Date.now()-start
        if(run.startsWith('composer-toggle-')){
          if(cycle===0)await wc.insertText('Unsent draft')
          await wait(()=>js("document.activeElement.value==='Unsent draft'"),1200)
          // Exercise the same toggle when the field has already lost focus.
          if(cycle%2)await js("document.activeElement.blur()")
          await click('.island-glass canvas')
        }else{
          wc.sendInputEvent({type:'keyDown',keyCode:'Escape'})
          wc.sendInputEvent({type:'keyUp',keyCode:'Escape'})
        }
        await wait(async()=>!await coords(input),1600)
        attempts.push({cycle,ms,closed:true})
      }catch(e){attempts.push({cycle,error:e.message});break}
    }
    fs.writeFileSync(out,JSON.stringify(attempts,null,2))
    return
  }
  const fixture=path.join(require('os').homedir(),'JarvisAcceptance',run)
  if(cases.some(([p])=>p.includes('%LAB%'))){
    if(fs.existsSync(fixture))throw Error('Use a new fixture name')
    fs.mkdirSync(path.join(fixture,'Inbox'),{recursive:true})
    for(const [name,data] of Object.entries({'dawn.txt':'amber','dawn2.txt':'amber','dawn.csv':'a,b','graph.png':'fixture','build.py':'print(24)'}))fs.writeFileSync(path.join(fixture,'Inbox',name),data)
  }
  await sleep(700)
  const idle=await wc.capturePage()
  fs.writeFileSync(path.join(dir,run+'-idle.png'),idle.toPNG())
  const sample=()=>{const processes=app.getAppMetrics();return {count:processes.length,wsMiB:Math.round(processes.reduce((a,v)=>a+v.memory.workingSetSize,0)/1024),cpu:processes.reduce((a,v)=>a+v.cpu.percentCPUUsage,0).toFixed(1)}}
  sample()
  if(run.startsWith("layout")){
    const shots=[]
    async function record(name){
      const rects=await js("Object.fromEntries(['.island-glass','.island-readout','.island-wave','.island-actions','.island-mic'].flatMap(s=>{const el=document.querySelector(s);if(!el||!el.offsetWidth)return [];const b=el.getBoundingClientRect();return [[s,[b.left,b.right,b.top,b.bottom]]]}))")
      const ordered=Object.entries(rects).sort((a,b)=>a[1][0]-b[1][0])
      const overlaps=ordered.filter(([,r],i)=>i&&ordered[i-1][1][1]>r[0]+.5)
      shots.push({name,rects,overlaps})
      const pic=await wc.capturePage()
      fs.writeFileSync(path.join(dir,run+'-'+name+'.png'),pic.toPNG())
    }
    await record("initial")
    await sleep(3000)
    await record("rest")
    const point=await coords(".island-glass")
    wc.sendInputEvent({type:"mouseMove",...point})
    await sleep(800)
    await record("hover")
    fs.writeFileSync(out,JSON.stringify(shots,null,2))
    return
  }
  if(run.startsWith("parallel")){
    const original=await js("Object.keys(window.__jarvisResponses||{})")
    const requests=[]
    win.focus();wc.focus()
    for(const [prompt,expected] of cases){
      if(!await coords(input))await click('.island-glass canvas')
      await wait(()=>coords(input),5500)
      await js("document.querySelector("+JSON.stringify(input)+").focus()")
      await wc.insertText(prompt)
      await wait(()=>js("document.activeElement.value==="+JSON.stringify(prompt)),2400)
      const submitted=Date.now()
      await js("document.activeElement.form.requestSubmit()")
      requests.push({prompt,expected,submitted})
      await sleep(85)
    }
    const answers=await wait(async()=>{
      const data=await js("Object.values(window.__jarvisResponses||{}).filter(r=>!"+JSON.stringify(original)+".includes(r.requestId))")
      return data.length>=cases.length?data:null
    },25000)
    fs.writeFileSync(out,JSON.stringify({requests,answers},null,2))
    return
  }
  let serial=0;
  for(const [prompt,expected] of cases){
    const row={id:run+'-'+(++serial),prompt,expected,started:Date.now()};
    try{
      win.focus();wc.focus();
      const followRun=run.startsWith("chain-")
      if(followRun)row.alreadyOpen=!!await coords(input)
      if(!await coords(input))await click('.island-glass canvas');
      await wait(()=>coords(input),4500);await js("document.querySelector("+JSON.stringify(input)+").focus()");
      await wait(()=>js("document.activeElement.matches("+JSON.stringify(input)+")"),2200)
      const instruction=prompt.replaceAll('%LAB%',fixture)
      if(!voiceCase)await wc.insertText(instruction);
      if(!voiceCase)await wait(()=>js("document.activeElement.value==="+JSON.stringify(instruction)),2000)
      const before=await js('Object.keys(window.__jarvisResponses||{})')
      if(/volume/i.test(prompt)) row.volumeBefore=observedVolume()
      row.submitted=Date.now();
      if(voiceCase){
        row.source='Synthetic speech · local WAV'
        const mic='.island-mic'
        if(voiceCase[1]==='wake'){
          await click('button[aria-label="Voice mode"]')
          await wait(()=>coords('.voice-options button:nth-child(2)'),2400)
          await sleep(270)
          fs.writeFileSync(path.join(dir,run+'-picker.png'),(await wc.capturePage()).toPNG())
          await click('.voice-options button:nth-child(2)')
        }else await click(mic)
        if(voiceCase[1]==='wake'){
          await wait(()=>js("Object.keys(window.__jarvisResponses||{}).length>"+before.length),18000)
          await click('button[aria-label="Voice mode"]')
          await wait(()=>coords('.voice-options button:first-child'),2000)
          await sleep(260)
          await click('.voice-options button:first-child')
        }
      }else if(followRun){
        wc.sendInputEvent({type:'keyDown',keyCode:'Enter'})
        wc.sendInputEvent({type:'char',keyCode:'\r'})
        wc.sendInputEvent({type:'keyUp',keyCode:'Enter'})
        await wait(()=>js("document.querySelector("+JSON.stringify(input)+")?.value===''"),1600)
      }else await js("document.activeElement.form.requestSubmit()")
      if(run.startsWith('ff-dialog'))fs.writeFileSync(run+'.submitted',String(Date.now()))
      row.accepted=await js("!document.querySelector("+JSON.stringify(input)+")?.value")
      const r=await wait(()=>js('Object.values(window.__jarvisResponses||{}).find(x=>!'+JSON.stringify(before)+'.includes(x.requestId))||null'),39000)
      row.ms=Date.now()-row.submitted;row.requestId=r.requestId;
      if(/volume|sound level|loud/i.test(prompt)) row.volumeAfter=observedVolume()
      row.reply=r.content.replace(/(Visible text · )[^\n]*/ig,"$1[withheld]").replace(/(Notepad · )[^\n]*/ig,"$1[title withheld]").replace(/[A-Z]:\\Users\\[^\\\s]+/ig,'%USERPROFILE%').slice(0,1100);
      row.localPlan=r.synapse?.evidence?.filter(t=>typeof t==="string"&&t.startsWith("Local Llama proposal"));row.route=r.synapse?.decision;row.tools=r.synapse?.tools;row.claim=r.synapse?.verified;row.timings=r.timings;row.calls=r.synapse?.apiCalls;row.intervals=r.synapse?.intervals;row.models=r.synapse?.models
      const desktop=require('./src/lib/os/win32.cjs').getDesktopContextNative(50)
      if(run.startsWith('chain-world')){
        row.observedApp=desktop.windows.find(w=>w.hwnd===desktop.foregroundHwnd)?.process
        if(/^(notepad|mspaint|paint|snippingtool|microsoft.media.player|microsoft.zunemusic|systemsettings|time|applicationframehost)$/i.test(row.observedApp)){
          const obs=require('child_process').spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
            'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes;$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new('+Number(desktop.foregroundHwnd)+'));$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|ForEach-Object {$c=$_.Current;if(!$c.IsOffscreen -and !$c.IsPassword -and $c.ControlType.ProgrammaticName -match "Button|TabItem|MenuItem|Slider" -and $c.Name -match "^[a-zA-Z -]{2,35}$"){$suffix="";try{if($_.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq "On"){$suffix=" ON"}}catch{};try{if($_.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected){$suffix=" SELECTED"}}catch{};try{if($_.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState -eq "Expanded"){$suffix=" EXPANDED"}}catch{};try{if($c.ControlType.ProgrammaticName -match "Slider"){$suffix=" "+$_.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).Current.Value}}catch{};Write-Output ($c.Name+$suffix)}}|Select-Object -First 80'],{windowsHide:true,encoding:'utf8',timeout:3500})
          row.observedLabels=obs.stdout?.trim()?.split(/\r?\n/)
        }
      }
      if(run.startsWith('chain-folder')){
        const probe=require('child_process').execFileSync("powershell.exe",["-NoProfile","-File",path.join(dir,"observe-folder.ps1"),String(desktop.foregroundHwnd)],{windowsHide:true,encoding:'utf8',timeout:5000})
        row.observedFolder=probe.trim()
      }
      if(/foreground/.test(expected))row.foreground=desktop.windows.find(w=>w.hwnd===desktop.foregroundHwnd)?.process
      row.windows=desktop.windows.filter(w=>/^(notepad|mspaint|paint|calculatorapp|calculator)$/i.test(w.process)).map(w=>({app:w.process,front:w.hwnd===desktop.foregroundHwnd}))
      if(fs.existsSync(fixture))row.files=fs.readdirSync(fixture,{recursive:true}).filter(f=>fs.statSync(path.join(fixture,f)).isFile()).map(f=>[f,fs.readFileSync(path.join(fixture,f),'utf8').replaceAll(fixture,'%LAB%').slice(0,700)])
      if(/Paint received|Paint linework|missed part|enclosed areas/.test(row.reply)){
        try{require('child_process').execFileSync('powershell.exe',['-NoProfile','-File',path.join(dir,'canvas.ps1'),path.join(dir,row.id+'-canvas.png')],{windowsHide:true,timeout:9500})}catch{row.canvasEvidence=false}
      }
      if(/\b(ram|memory)\b/i.test(prompt)){
        try{row.system=JSON.parse(require('child_process').execFileSync('powershell.exe',['-NoProfile','-File',path.join(dir,'processes.ps1')],{windowsHide:true,timeout:8000,encoding:'utf8'}))}catch{row.system=null}
      }
      if(/work|screen/i.test(prompt))row.apps=desktop.windows.map(w=>w.process)
      if(run.startsWith('nav')||run.startsWith('cross')||/Calculator display/.test(expected)){
        const mode=/brightness/i.test(prompt)?'settings':/notepad/i.test(prompt)?'Notepad':/paint/i.test(prompt)?'mspaint':/calculator/i.test(prompt)?'calculator':''
        if(mode)try{row.observed=JSON.parse(require('child_process').execFileSync('powershell.exe',['-NoProfile','-File',path.join(dir,'observe.ps1'),mode],{windowsHide:true,timeout:12000,encoding:'utf8'}))}catch{row.observed=null}
      }
      if(/paint/i.test(prompt)&&/notepad/i.test(prompt)){
        try{row.paint=JSON.parse(require("child_process").execFileSync("powershell.exe",["-NoProfile","-File",path.join(dir,"observe.ps1"),"mspaint"],{windowsHide:true,timeout:6000,encoding:"utf8"}))}catch{row.paint=null}
      }
      await sleep(120);row.shown=await js('document.body.innerText.includes('+JSON.stringify(r.content.slice(0,18))+')')
      if(followRun)row.composer=await js("(()=>{const el=document.querySelector("+JSON.stringify(input)+"); if(!el)return null; const r=el.getBoundingClientRect();return {visible:r.top>=0&&r.bottom<=innerHeight&&r.width>40,focused:document.activeElement===el}})()")
      if(process.env.PARITY_SHOTS==='1'&&!prompt.includes('%LAB%')&&!/window|screen|visible|foreground|active|looking|notepad/i.test(prompt)&&!/video|ram|workspace|process|memory/i.test(prompt)&&[1,5].includes(serial)){await sleep(300);const pic=await wc.capturePage();fs.writeFileSync(path.join(dir,row.id+'.png'),pic.toPNG())}
    }catch(e){row.error=e.message.slice(0,100);row.ms=row.submitted?Date.now()-row.submitted:null;row.ui=await js("Array.from(document.querySelectorAll('input')).map(x=>x.placeholder).slice(0,5)")}
    row.electron=sample();rows.push(row);fs.writeFileSync(out,JSON.stringify(rows,null,2));console.log(row.id,row.ms,row.route,row.error||'');
    if((!row.submitted||!row.accepted)&&row.error)break;
    await sleep(230)
  }
}
app.whenReady().then(main).catch(e=>console.error(e.message)).finally(()=>app.exit(0))
