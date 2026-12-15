import {spawn, type ChildProcess} from "node:child_process";
import path from "node:path";
import {existsSync} from "node:fs";

const state=globalThis as typeof globalThis & {__continuityShortcut?:ChildProcess};

// The status route runs at server startup and on later pairing checks.
export function startContinuityShortcut(){
  if(process.platform!=="win32" || state.__continuityShortcut || process.env.JARVIS_NO_HANDOFF_WINDOW)return;
  const exe=path.join(process.cwd(),"node_modules","electron","dist","electron.exe");
  const entry=path.join(process.cwd(),"overlay","continuity-shortcut.cjs");
  if(!existsSync(exe)||!existsSync(entry))return;
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(exe,[entry,String(process.pid),process.env.PORT||"3000"],{
    env,windowsHide:true,stdio:["ignore","ignore","inherit"]
  });
  state.__continuityShortcut=child;
  child.once("error",error=>console.warn("[Continuity] Shortcut unavailable",error.message));
  child.once("close",()=>{
    if(state.__continuityShortcut===child)delete state.__continuityShortcut;
  });
  child.unref();
}
