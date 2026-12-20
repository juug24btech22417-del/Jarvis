const path=require('path'),fs=require('fs'),{spawn}=require('child_process')
const [task,run,cases]=process.argv.slice(2)
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|TEMP|TMP|LOCALAPPDATA|APPDATA|SYSTEMROOT|COMSPEC|USERPROFILE|WINDIR|PROGRAMFILES.*|HOMEDRIVE|HOMEPATH|PATHEXT|SYSTEMDRIVE|PROGRAMDATA|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|USERNAME|PUBLIC|ALLUSERSPROFILE|PSModulePath|OS)$/i.test(key)))
Object.assign(env,{PORT:'3046',JARVIS_REMOTE_PORT:'3386',JARVIS_SYNAPSE_WS_PORT:'3096',NEXT_TELEMETRY_DISABLED:'1',JARVIS_ORB_SERVER:'http://127.0.0.1:3046',PARITY_OUT:process.env.PARITY_OUT,DATABASE_URL:'file:'+path.resolve('test.sqlite'),JARVIS_REMOTE_DEVICE_FILE:path.resolve('test-remote.json'),PARITY_RUN:run,PARITY_CASES:cases,PARITY_SHOTS:'1'})
const server=task==='server'
if(!server&&process.env.PARITY_DESKTOP==='yes')env.JARVIS_ORB_SERVER='http://127.0.0.1:3000'
if(server&&process.env.PARITY_ONLINE==='yes'){
 env.PARITY_ONLINE='yes'
 if(process.env.PARITY_FREE==='yes')env.OPENROUTER_API_KEY=require('node:util').parseEnv(fs.readFileSync(path.resolve(process.env.PARITY_OUT,'../../jarvis/.env.local'),'utf8')).OPENROUTER_API_KEY
}
const args=server?['--require','./isolate.cjs','node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3046']:['orb-run.cjs']
const log=fs.openSync((server?'server':run)+'.log','w')
const child=spawn(server?process.execPath:require('electron'),args,{windowsHide:true,env,stdio:['ignore',log,log],detached:server})
fs.writeFileSync((server?'server':'orb')+'.pid',String(child.pid))
if(server)child.unref()
