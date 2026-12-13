const {randomUUID}=require("node:crypto");
module.exports=function({ctx,api,latest}){
  const plans=new Map();
  const split=text=>text.split(/\s*(?:,\s*(?:and\s+)?then\s+|\s+(?:and\s+)?then\s+|\s+and\s+(?=open |launch |start |mute |send |get ))/i);
  function step(text){
    const name=text.toLowerCase().trim().replace(/[.!?]$/,"");
    const launch=name.match(/^(?:please )?(?:open|launch|start) (?:the )?(.+?)(?: on (?:my |the )?laptop)?$/);
    const app=launch&&Object.entries(ctx.apps).find(([key,a])=>[key,a.label.toLowerCase()].includes(launch[1].replace("note pad","notepad").replace("google chrome","chrome")));
    if(app)return {title:"Open "+app[1].label,run:()=>ctx.launchApp(app[0])};
    if(/^(?:mute|toggle mute)(?: the| my)?(?: audio| laptop| sound)?$/.test(name))return {title:"Mute laptop volume",run:()=>require("./volume.cjs").setMasterVolume(0)};
    if(/^(?:get|send|open|show).*?(?:latest|newest|last).*pdf/.test(name))return {title:"Open newest Downloads PDF on this phone",run:id=>latest(id,true)};
    const volume=name.match(/^(?:set |change )?(?:the )?volume (?:to )?(\d{1,3})(?:%| percent)?$/);
    if(volume&&+volume[1]<=100)return {title:"Set volume to "+volume[1]+"%",run:()=>require("./volume.cjs").setMasterVolume(+volume[1])};
    const note=text.match(/^(?:write|save|create) (?:a )?note(?: saying| called)?\s+(.+)$/i);
    if(note)return {title:"Save in Notes · "+note[1],run:()=>api("notes",{action:"create",title:"Jarvis "+Date.now(),content:note[1]})};
  }
  function view(plan){
    return {id:plan.id,goal:plan.goal,status:plan.status,steps:plan.steps.map(({title,status,detail})=>({title,status,detail})),error:plan.error,question:plan.question};
  }
  function update(plan,job){
    plan.status=job.status;plan.error=job.error;
    plan.steps=(job.plan?.steps||[]).map(s=>{
      const result=job.results?.find(r=>r.stepId===s.id);
      return {title:s.title||s.kind,detail:s.kind+" · "+JSON.stringify(s.params),
        status:result?.status||(job.inFlightStepIds?.includes(s.id)?"running":"pending")};
    });
    plan.question=job.plan?.steps?.find(s=>s.id===job.checkpointStepId)?.params?.question;
  }
  async function create(owner,goal,onlyLocal=false){
    const steps=split(goal).map(step);
    const local=steps.every(Boolean);
    if(!local&&onlyLocal)return null;
    if(!goal||goal.length>600)throw Error("Give Jarvis a goal up to 600 characters.");
    const plan={owner,id:randomUUID(),goal,status:"awaiting_approval",steps,created:Date.now()};
    if(!local){
      const job=await api("agent",{goal,auto:false,watch:false});
      plan.job=job.id;update(plan,job);
    }
    for(const [key,p] of plans)if(p.created<Date.now()-3600000)plans.delete(key);
    plans.set(plan.id,plan);
    return view(plan);
  }
  async function run(plan){
    try{
      for(const s of plan.steps){
        if(plan.status==="cancelled")return;
        s.status="running";
        try{await s.run(plan.owner);s.status="ok"}catch(e){s.status="error";throw e}
      }
      if(plan.status!=="cancelled")plan.status="done";
    }catch(e){plan.error=e.message||"Check the laptop and retry.";plan.status="failed"}
  }
  async function action(owner,b){
    if(!owner)throw Error("Use the paired phone to review this plan.");
    if(b.action==="plan")return create(owner,String(b.goal||"").trim());
    const p=plans.get(b.id);
    if(!p||p.owner!==owner||p.created<Date.now()-3600000)throw Error("This plan expired. Ask Jarvis to plan it again.");
    if(b.action==="status"&&p.job&&p.status==="running")update(p,await api("agent?jobId="+encodeURIComponent(p.job)));
    if(b.action==="cancelPlan"){
      p.status="cancelled";
      if(p.job)await api("agent",{jobId:p.job,action:"cancel"});
    }
    if(["approvePlan","answerPlan"].includes(b.action)){
      const answer=b.action==="answerPlan";
      if(p.status!==(answer?"paused_checkpoint":"awaiting_approval")||!p.steps.length)throw Error("Refresh the plan and check its status.");
      if(answer&&!String(b.text||"").trim())throw Error("Enter a checkpoint answer.");
      p.status="running";
      if(!p.job)void run(p);
      else void api("agent",{jobId:p.job,action:answer?"resume":"approve",pick:String(b.text||"").slice(0,1000)})
        .then(job=>update(p,job)).catch(()=>{p.error="Check Missions on your laptop for the latest status."});
    }
    return view(p);
  }
  return {action,async command(owner,text){
    if(!owner)return;
    const match=text.match(/^(?:computer agent|agent|mission|plan a mission|plan this)[,: ]+(.+)$/i);
    if(!match&&split(text).length<2)return;
    const plan=await create(owner,match?match[1]:text,!match);
    if(plan)return {view:"plan",plan:plan.id,reply:"Review the steps in Computer Agent before anything runs."};
  }};
};
