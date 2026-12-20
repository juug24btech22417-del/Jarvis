const fs=require("fs")
process.chdir(__dirname)
const labels={P:"PASS",A:"PARTIAL",F:"FAIL",U:"UNVERIFIED",B:"BLOCKED",N:"NOT TESTED",C:"CLARIFICATION"}
const grades={
 before:"FFFFPFFFP",complex:"PAPAP",retest:"PAPPP",final:"PPPPP",
 fresh:"PPFAPFPPPC"+"UAPPUUUCCF"+"FFFFFFFPPF",
 followup:"PPPPPFFP",after:"PPPPPPPPP",navigation:"FFNNNNNNN",nav2:"PPPPPPPPB",
 navLive:"FFFFFFNNN",challenge:"FFFF",real:"FFPA",examples:"FFPA",
 navResult:"UUAPPPPPU",navVerify:"UUAFAFFFU",cross:"PPUPPPP",painting:"BFFP",sketch:"FFF",drawing:"FBF",artwork:"FFP",unfamiliar:"CFPU",boat:"F",boatRetry:"F",star:"F",geometry:"F",illustration:"F",browserControls:"FPPP",browserRetest:"FFFP",desktopLive:"FFFP",liveLookup:"FFFP",toolbar:"PPPP",daily:"UPPP",verifyLive:"PP",vector:"A"
}
const groups={},records=[],performance=["id,status,submit_to_response_ms,server_ms,first_visible_ms"],resources=["id,electron_processes,working_set_mib,cpu_percent"],models=["id,model,status,ms,first_token_ms,total_tokens"]
for(const [run,scores] of Object.entries(grades)){
 if(!fs.existsSync(run+"-raw.json"))continue
 const rows=JSON.parse(fs.readFileSync(run+"-raw.json","utf8"))
 const cases=JSON.parse(fs.readFileSync(({vector:"boat",desktopLive:"browserControls",liveLookup:"browserControls",toolbar:"browserControls",verifyLive:"confirm",illustration:"boat",browserRetest:"browserControls",boatRetry:"boat",painting:"creative",artwork:"sketch",real:"challenge",examples:"challenge",navVerify:"navLive",navResult:"navLive",before:"baseline",after:"baseline",final:"complex",retest:"complex",nav2:"navigation"}[run]||run)+".json","utf8"))
 if(cases.length!==scores.length)throw Error(run+" classification length "+scores.length)
 const times=[]
 const counts=Object.fromEntries(Object.values(labels).map(l=>[l,0]))
 cases.forEach(([prompt,expected],i)=>{
  const r=rows[i]||{prompt,expected,id:run+"-"+(i+1)}
  const status=labels[scores[i]]
  if(!rows[i]&&status!=="NOT TESTED")throw Error("No evidence "+r.id)
  counts[status]++
  if(r.ms!=null)times.push(r.ms)
  records.push({id:r.id,prompt,expected,status,ms:r.ms??null,raw:run+"-raw.json",row:i+1,intervention:false})
  performance.push([r.id,status,r.ms,r.timings?.serverTotalMs??"",null].join(","))
  if(r.electron)resources.push([r.id,r.electron.count,r.electron.wsMiB,r.electron.cpu].join(","))
  for(const m of r.models||[])models.push([r.id,m.model,m.status,m.ms,m.firstToken,m.tokens].join(","))
 })
 times.sort((a,b)=>a-b)
 groups[run]={...counts,attempted:rows.length,samples:times.length,maxMs:times.at(-1),...(times.length>=20?{medianMs:(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2,p95Ms:times[Math.ceil(times.length*.95)-1]}:{})}
}
const concurrent={}
for(const run of ["parallel","parallel2"]){
 const {requests,answers}=JSON.parse(fs.readFileSync(run+"-raw.json","utf8"))
 const scores=run==="parallel"?["P","F","P"]:["P","P","P"]
 const order=run==="parallel"?[2,1,0]:[2,0,1]
 concurrent[run]=requests.map((r,i)=>{
  const answer=answers[order[i]]
  const status=labels[scores[i]],ms=answer.at-r.submitted
  performance.push([run+"-"+(i+1),status,ms,answer.timings?.serverTotalMs??"",null].join(","))
  for(const m of answer.synapse?.models||[])models.push([run+"-"+(i+1),m.model,m.status,m.ms,m.firstToken,m.tokens].join(","))
  return {...r,status,ms,requestId:answer.requestId,intervals:answer.synapse?.intervals,raw:run+"-raw.json"}
 })
}
fs.writeFileSync("test-results.json",JSON.stringify({groups,records,concurrent},null,2))
for(const [name,data] of Object.entries({"performance":performance,"model-performance":models,"resource-usage":resources}))fs.writeFileSync(name+".csv",data.join("\n")+"\n")
console.table(groups)
