const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const path=require('node:path')
module.exports=function registerVoice({app,ipcMain},window,server){
  const fs=require('node:fs')
  const dir=path.join(process.env.LOCALAPPDATA||'','Jarvis','Voice')
  const python=path.join(dir,'env','Scripts','python.exe')
  const script=path.resolve(__dirname,'../scripts/orb-speech.py')
  const available=()=>[python,script,path.join(dir,'base.en','model.bin')].every(file=>fs.existsSync(file))
  let worker=null,active=null,expiry, vocabulary=''
  // Read once, away from the mic path. Only local, short application labels
  // are eligible as decoding hints. No transcripts leave this process tree.
  if(process.platform==='win32'&&available()){
    require('node:child_process').execFile('powershell.exe',[
      '-NoProfile','-NonInteractive','-Command',
      "(Get-StartApps).Name | Where-Object {$_ -cmatch '^[A-Za-z][A-Za-z0-9-]{2,14}$'} | Sort-Object Length"
    ],{windowsHide:true,timeout:10000},(error,stdout)=>{
      if(!error)vocabulary=stdout.split(/\r?\n/).filter(Boolean).join(', ').slice(0,440)
    })
  }
  function close(){
    clearTimeout(expiry)
    clearTimeout(active?.timer)
    active=null
    const child=worker;worker=null
    child?.kill()
  }
  function emit(msg){
    if(!active)return
    const {wc}=active
    if(!wc.isDestroyed())wc.send('orb:speech',msg)
    if(['error','review','final','silence'].includes(msg.kind)){
      clearTimeout(active.timer)
      active=null
      expiry=setTimeout(close,900000)
    }
  }
  function boot(){
    if(worker)return worker
    const child=worker=spawn(python,['-I','-u',script],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    const fail=()=>{
      if(worker!==child)return
      emit({kind:'error',text:'Speech engine stopped. Run the local voice setup and retry.'})
      close()
    }
    child.once('error',fail);child.once('close',fail);child.stdin.once('error',fail)
    createInterface({input:child.stdout}).on('line',line=>{
      if(child!==worker)return
      try{const msg=JSON.parse(line);if(msg.kind!=='loaded')emit(msg)}catch{}
    })
    expiry=setTimeout(close,900000)
    return child
  }
  if(process.platform==='win32'&&available())boot()
  ipcMain.handle('orb:listen',async(e,on)=>{
    const wc=window()?.webContents
    if(!wc||wc!==e.sender||e.senderFrame!==wc.mainFrame||new URL(wc.getURL()).origin!==new URL(server).origin)return false
    if(active)close()
    if(!on)return true
    if(process.platform!=='win32')return false
    if(available()){
      const child=boot()
      clearTimeout(expiry)
      active={wc,timer:setTimeout(()=>{
        emit({kind:'error',text:'Speech timed out. Check the microphone, then try again.'})
        close()
      },39000)}
      child.stdin.write(JSON.stringify({op:'listen',hint:vocabulary})+'\n')
      return true
    }
    // Windows speech remains available on machines without a local model.
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../scripts/orb-listen.ps1')],{windowsHide:true,stdio:['ignore','pipe','pipe']})
    worker=child
    const job=active={child,wc}
    function windowsEvent(msg){
      if(job!==active)return
      if(!wc.isDestroyed())wc.send('orb:speech',msg)
      if(['error','review','final'].includes(msg.kind))close()
    }
    const fail=()=>windowsEvent({kind:'error',text:'Windows dictation stopped. Check microphone permissions and installed speech languages.'})
    child.once('error',fail);child.once('close',fail)
    job.timer=setTimeout(fail,38000)
    createInterface({input:child.stdout}).on('line',line=>{try{windowsEvent(JSON.parse(line))}catch{ /* Ignore non-protocol diagnostics. */ }})
    return true
  })
  app.on('before-quit',close)
  return close
}
