import os from "node:os"
import {getWinHelper} from "./winHelper"
import {getDesktopContext} from "@/lib/computer/desktop"
import {getPrivacyState,isSensitiveWindow,redactSecrets} from "./privacy"

export async function memoryReport(count:number,signal:AbortSignal) {
 const sample=await getWinHelper().request<{groups:{name:string;bytes:number;count:number}[]}>("memory",{},6500,signal)
 if(!sample.groups?.length)throw Error("Windows couldn't read process memory. Try Task Manager → Processes.")
 const gb=(v:number)=>(v/1073741824).toFixed(1)
 const rows=sample.groups.slice(0,Math.min(10,count)).map(({name,bytes,count},i)=>{
  const advice=/jarvis audio/i.test(name)&&count>1?"Duplicated workers. Restart Jarvis once idle.":
    /chrome|firefox|comet|msedge|brave/i.test(name)?"Save forms and close unused tabs individually.":
    /jarvis|node|powershell|python|electron|code/i.test(name)?"May host active work. Check running tasks before quitting.":
    /svchost|system|dwm|defender|MsMpEng|memory compression|secure/i.test(name)?"Windows component. Leave running.":
    "Save work and exit normally only if unused."
  return (i+1)+". "+redactSecrets(name)+" ×"+count+" · "+Math.round(bytes/1048576)+" MiB. "+advice
 })
 return gb(os.freemem())+" of "+gb(os.totalmem())+" GiB available. Largest grouped working sets (shared pages can overlap):\n"+rows.join("\n")+"\nNo apps closed. I can't verify unsaved work or diagnose a leak from one reading."
}

export async function workspaceReport(limit:number,signal:AbortSignal){
 if(getPrivacyState().screenCapturePaused)throw Error("Screen awareness is paused in privacy settings.")
 const ctx=await getDesktopContext()
 if(!ctx)throw Error("Windows did not expose the desktop. Unlock it and retry.")
 signal.throwIfAborted()
 const wins=ctx.windows.filter(w=>w.title&&!/^pop-?uphost$/i.test(w.title)&&!isSensitiveWindow(w.process,w.title)&&!/^electron$/i.test(w.process))
 if(!wins.length)throw Error("No eligible windows to inspect. Bring a non-private app forward.")
 const apps=[...new Set(wins.map(w=>w.process==="ApplicationFrameHost"?redactSecrets(w.title).slice(0,32):w.process))]
 const suggestions=new Set<string>(),hints=new Set<string>()
 for(const w of wins){
  const identity=w.process+" "+w.title
  if(/terminal|powershell|cmd|code|studio|pycharm/i.test(identity)){
    hints.add("development or terminal work")
    suggestions.add("Snap the terminal beside your editor so test errors stay visible as you edit.")
  }
  if(/notepad|winword|wordpad|obsidian/i.test(w.process)){
    hints.add("drafting notes")
    suggestions.add("Keep the notes beside the reference window and save before switching tasks.")
  }
  if(/chrome|comet|firefox|msedge|brave/i.test(w.process)){
    hints.add("web browsing")
    suggestions.add("Group related browser tabs and suspend unused ones after saving forms.")
  }
  if(/paint|designer|photoshop|figma/i.test(identity)){
    hints.add("visual editing")
    suggestions.add("Save a separate working copy before experimenting with the image.")
  }
  if(/calculator|excel/i.test(identity)){
    hints.add("calculations")
    suggestions.add("Keep a named note of the inputs and result so you can reproduce the calculation.")
  }
 }
 const web=wins.filter(w=>/chrome|comet|firefox|msedge|brave/i.test(w.process))
 if(web.length>1)suggestions.add("You have "+web.length+" browser windows. Keep reference tabs in one window and the task itself in the other.")
 if(wins.length>1)suggestions.add("Use Win+Tab to review all "+wins.length+" eligible windows before switching context.")
 if(wins.length>3)suggestions.add("Move unrelated windows to a second virtual desktop to reduce switching.")
 if(!suggestions.size)throw Error("I see "+apps.join(", ")+" but can't infer the task. Which window should I inspect?")
 return "Open windows · "+apps.join(", ")+".\nWindow evidence suggests "+[...hints].join(", ")+". Your exact goal and document contents are unverified.\n"+[...suggestions].slice(0,limit).map((v,i)=>(i+1)+". "+v).join("\n")
}
