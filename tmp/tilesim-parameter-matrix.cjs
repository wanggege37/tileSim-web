const fs=require("node:fs"),crypto=require("node:crypto"),assert=require("node:assert/strict");
const seed=JSON.parse(fs.readFileSync("tmp/tilesim-round3.json")).find(x=>x.case==="single device llama3-8b prefill").input;
const root=(process.env.TILESIM_MATRIX_URL??"http://localhost:5190")+"/api/runs", delay=ms=>new Promise(r=>setTimeout(r,ms)), result=[];
const cards=[1,2,3,4,8],counts=[1,4,16,64,128], phases=["prefill","decode","mixed"];
const cases=[];
for(const tp of cards) for(const count of counts) for(const phase of phases) cases.push({suite:"matrix",tp,count,phase});
for(const tp of [1,4]) for(const scheduler of ["fifo","decode_priority","fabric_backpressure_aware","starvation_aware"]) for(const batch of [1,8]) cases.push({suite:"scheduler",tp,count:16,phase:"mixed",scheduler,batch});
for(const tp of [2,4,8]) for(const bw of [10,450,2000]) for(const lat of [0.1,20]) cases.push({suite:"fabric",tp,count:4,phase:"mixed",bw,lat});
for(const tp of [1,4]) for(const fidelity of ["default","des"]) for(const scale of [1,8]) for(const model of ["llama3-8b","qwen3-0.6b"]) cases.push({suite:"tokens",tp,count:8,phase:"mixed",scale,model,fidelity});
for(const capacity of [64,256,1024,4096]) for(const tp of [1,4]) cases.push({suite:"kv",tp,count:16,phase:"mixed",capacity});
for(const tp of [1,2,4]) for(const count of [256,512,1024]) cases.push({suite:"upper",tp,count,phase:"prefill"});
for(const bad of ["empty","over_limit","zero_tp","zero_batch","duplicate_id","negative_bytes"]) cases.push({suite:"invalid",tp:2,count:4,phase:"prefill",bad});
function input(p,i){
 const v=structuredClone(seed), {runtime_trace:t,topology:wrap}=v.custom_inputs, g=wrap.topology;
 v.run_name="matrix-qa-"+i; v.fidelity_policy=p.fidelity??"des"; delete wrap.workload;
 g.devices=Array.from({length:p.tp},(_,j)=>({device_id:"gpu"+j,device_type:"GPU",group_id:"node0"}));
 const members=g.devices.map(d=>d.device_id);
 g.domains[0].member_devices=members;g.domains.length=1;g.module_bindings.length=1;
 const bandwidth_gbps=p.bw??450,latency_us=p.lat??0.8;
 Object.assign(g.module_bindings[0].override_params,{bandwidth_gbps,latency_us});
 g.links=members.flatMap((src_device,j)=>members.slice(j+1).map(dst_device=>({link_id:src_device+"-"+dst_device,src_device,dst_device,domain_id:"su0",bandwidth_gbps,latency_us})));
 Object.assign(t.policy,{kv_capacity_tokens:p.capacity??65536,initial_kv_tokens:0,max_active_requests:16,max_batch_size:p.batch??4,batch_scheduler:p.scheduler??"decode_priority",kv_fragmentation_overhead:0,kv_admission_watermark:1});
 t.requests=Array.from({length:p.bad==="over_limit"?1025:p.bad==="empty"?0:p.count},(_,j)=>{
  const phase=p.phase==="mixed"?(j%2?"prefill":"decode"):p.phase;
  return {request_id:"r"+j,model_id:p.model??"llama3-8b",arrival_time_ps:j*1000,phase,prompt_tokens:128*(p.scale??1),decode_tokens:phase==="decode"?4*(p.scale??1):0,kv_tokens:128*(p.scale??1),priority_class:j%3,tp_degree:p.tp,participants:members,message_size_bytes:p.tp===1?0:262144,...(p.tp===1?{}:{collective_type:phase==="decode"?"AllReduce":"AllGather"})};
 });
 if(p.bad==="zero_tp")t.requests[0].tp_degree=0;
 if(p.bad==="zero_batch")t.policy.max_batch_size=0;
 if(p.bad==="duplicate_id")t.requests[1].request_id=t.requests[0].request_id;
 if(p.bad==="negative_bytes")t.requests[0].message_size_bytes=-1;
 return v;
}
const get=url=>fetch(url,{signal:AbortSignal.timeout(25000)});
async function run(p,i){
 const v=input(p,i), started=performance.now(), out={id:i,...p};
 const post=await fetch(root,{method:"POST",signal:AbortSignal.timeout(35000),headers:{"Content-Type":"application/json","Idempotency-Key":"matrix-r4-20261212-"+i},body:JSON.stringify(v)});
 const b=await post.json();out.http=post.status;
 if(p.bad){out.result=post.status===400?"expected_rejection":"unexpected_response";out.error=b.error;return out;}
 if(post.status!==202){out.result="submit_failure";out.error=b.error;return out;}
 out.run_id=b.run_id;
 const u=root+"/"+b.run_id;
 let state;
 for(let k=0;k<1500;k++){
  state=await get(u).then(r=>r.json());
  if(["completed","failed","cancelled"].includes(state.status))break;
  await delay(240);
 }
 out.state=state.status;
 out.seconds=Math.round((performance.now()-started)/10)/100;
 if(state.status!=="completed"){out.result="run_failure";out.error=state.error;return out;}
 try{
  const [reportsRes,manifestRes,eventsRes]=await Promise.all(["/reports","/artifacts","/events"].map(s=>get(u+s)));
  assert.equal(reportsRes.status,200);assert.equal(manifestRes.status,200);assert.equal(eventsRes.status,200);
  const [{reports},manifest,events]=await Promise.all([reportsRes.json(),manifestRes.json(),eventsRes.text()]);
  assert.match(events,/"status"\s*:\s*"completed"/);
  const m=reports.metrics;
  out.fabric=reports.run.summary.fabric_record_count;
  out.latency=reports.run.summary.end_to_end_latency_us;
  out.completed=m.summary.completed_request_count;
  out.requests=m.request_metrics.length;
  out.rejected=m.request_metrics.filter(r=>r.status==="rejected").length;
  out.report_status=reports.run.status;
  out.audit=reports.tail?.attribution_audit?.status;
  out.rejected_artifacts=manifest.rejected_artifacts;
  assert.equal(out.requests,p.count,"metric request count");
  assert.equal(m.request_metrics.filter(r=>r.status==="completed").length,out.completed,"completed count");
  if(p.suite!=="kv")assert.equal(out.completed,p.count,"all requests complete");
  if(p.tp===1)assert.equal(out.fabric,0,"single device fabric count");
  if(p.tp>1&&out.completed>0)assert.ok(out.fabric>0,"distributed fabric count");
  assert.ok(Number.isFinite(out.latency)&&out.latency>=0,"latency");
  if(reports.tail)assert.equal(reports.tail.attribution_audit.conserved,true);
  assert.deepEqual(manifest.rejected_artifacts,[]);
  const selected=p.suite==="matrix"&&![1,128].includes(p.count)?manifest.artifacts.filter(a=>a.artifact_id==="input-runtime-trace"||a.artifact_id==="metrics-report"):manifest.artifacts;
  for(const a of selected){
   const f=await get(u+"/files/"+a.artifact_id);
   assert.equal(f.status,200,a.artifact_id);
   const bytes=Buffer.from(await f.arrayBuffer());
   assert.equal(bytes.length,a.bytes,a.artifact_id);
   assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"),a.sha256,a.artifact_id);
  }
  out.hashes=selected.length;out.result="pass";
 }catch(e){out.result="evidence_failure";out.error=e.message;}
 return out;
}
(async()=>{
 const output=process.env.TILESIM_MATRIX_OUTPUT??"tmp/tilesim-parameter-matrix-results.json";
 const prev=process.env.TILESIM_MATRIX_RESUME?JSON.parse(fs.readFileSync(output)):[];
 for(const [i,p] of cases.entries()){
  if(i<Number(process.env.TILESIM_MATRIX_START??0)||i>Number(process.env.TILESIM_MATRIX_END??Infinity))continue;
  const saved=prev.find(r=>r.id===i);
  if(saved){result.push(saved);continue;}
  let row;
  try{row=await run(p,i);}catch(e){row={id:i,...p,result:"harness_error",error:String(e.cause??e)}}
  result.push(row);
  fs.writeFileSync(output,JSON.stringify(result,null,2)+"\n");
  console.log(i+1,cases.length,row.suite,row.tp,row.count,row.phase,row.result,row.error?JSON.stringify(row.error):"");
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
