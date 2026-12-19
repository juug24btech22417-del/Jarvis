const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const path=require('node:path')
module.exports=function registerVoice({app,ipcMain},window,server){
  let active=null
  function close(){
    const job=active;active=null
    if(job){clearTimeout(job.timer);job.child.kill()}
  }
  ipcMain.handle('orb:listen',async(e,on)=>{
    const wc=window()?.webContents
    if(!wc||wc!==e.sender||e.senderFrame!==wc.mainFrame||new URL(wc.getURL()).origin!==new URL(server).origin)return false
    close()
    if(!on)return true
    if(process.platform!=='win32')return false
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../scripts/orb-listen.ps1')],{windowsHide:true,stdio:['ignore','pipe','pipe']})
    const job=active={child}
    function emit(msg){
      if(job!==active)return
      if(!wc.isDestroyed())wc.send('orb:speech',msg)
      if(['error','review','final'].includes(msg.kind))close()
    }
    const fail=()=>emit({kind:'error',text:'Windows dictation stopped. Check microphone permissions and installed speech languages.'})
    child.once('error',fail);child.once('close',fail)
    job.timer=setTimeout(fail,38000)
    createInterface({input:child.stdout}).on('line',line=>{try{emit(JSON.parse(line))}catch{ /* Ignore non-protocol diagnostics. */ }})
    return true
  })
  app.on('before-quit',close)
  return close
}
