const fs=require("node:fs"),{execFile}=require("node:child_process");
const root="http://localhost:5193/api/runs", base=Date.now(), rows=require("./tilesim-high-card-results.json");
const cases=rows.map(x=>({id:"high-"+x.id,input:x.input,expect:x.group==="validation"?"reject":[8,10,12,13,22,25,37,38,39,40,41,42,43,44,47,48,49,50,51,52].includes(x.id)?"network":"complete"}));
for (const x of require("./tilesim-parameter-matrix-final.json").filter(x=>x.suite==="kv"&&x.result==="run_failure")){
 const input=structuredClone(rows.find(y=>y.id===35).input);
 input.custom_inputs.runtime_trace.requests.forEach((r,i)=>{r.tp_degree=x.tp;r.participants=Array.from({length:x.tp},(_,j)=>"gpu"+j);r.kv_tokens=128;r.prompt_tokens=128;r.decode_tokens=r.phase==="decode"?4:0;r.arrival_time_ps=i*1000;r.message_size_bytes=x.tp===1?0:262144;if(x.tp===1)delete r.collective_type;});
 input.custom_inputs.runtime_trace.policy.kv_capacity_tokens=x.capacity;
 input.custom_inputs.runtime_trace.policy.kv_page_size_tokens=64;
 cases.push({id:"kv-"+x.id,input,expect:x.capacity===64?"reject":"complete"});
}
const ctl=structuredClone(rows.find(x=>x.id===8).input);
const g=ctl.custom_inputs.topology.topology;
for(const edge of g.links) edge.domain_id="su0";
cases.push({id:"reachable-fallback",input:ctl,expect:"complete"});
const out=[];
async function run(c){
 const r=await fetch(root,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":"postfix-"+base+"-"+c.id},body:JSON.stringify(c.input)});
 const b=await r.json();const x={id:c.id,http:r.status,expect:c.expect,run_id:b.run_id};
 if(!b.run_id)return {...x,result:r.status===400&&c.expect==="reject"&&b.error?.field_path?"pass":"unexpected",error:b.error};
 const u=root+"/"+b.run_id;
 for(let i=0;i<380;i++){
 const s=await fetch(u).then(r=>r.json());
 if(["completed","failed","cancelled"].includes(s.status)){
   const events=await fetch(u+"/events").then(r=>r.text());x.state=s.status;x.error=s.error;x.cli=s.cli_error_code;
   x.terminal=events.includes('"status": "'+s.status+'"')||events.includes('"status":"'+s.status+'"');
   if(s.status==="completed"){
      const {reports}=await fetch(u+"/reports").then(r=>r.json());
      const m=await fetch(u+"/artifacts").then(r=>r.json());
      x.fabric=reports.run.summary.fabric_record_count;
      x.completed=reports.metrics.summary.completed_request_count;
      x.part=m.artifacts.find(y=>y.artifact_id==="week8-run-evidence")?.content_status;
      x.result=x.terminal&&c.expect!=="reject"&&x.completed===c.input.custom_inputs.runtime_trace.requests.length&&!m.rejected_artifacts.length?"pass":"unexpected";
   } else x.result=x.terminal&&c.expect==="network"&&s.cli_error_code==="route_unavailable"?"pass":"unexpected";
   return x;
 }
 await new Promise(r=>setTimeout(r,850));
 }
 return {...x,result:"wait_timeout"};
}
let next=0;Promise.all(Array.from({length:3},async()=>{while(next<cases.length){const c=cases[next++];let r;try{r=await run(c);}catch(e){r={id:c.id,result:"harness_error",error:e.message};}out.push(r);fs.writeFileSync("tmp/tilesim-fix-retest.json",JSON.stringify(out,null,2)+"\n");console.log(r.id,r.result,r.state??r.http,r.cli??r.error??"");}})).catch(e=>{console.error(e);process.exitCode=1;});
