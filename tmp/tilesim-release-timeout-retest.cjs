const fs = require("node:fs");
const port = process.argv[2] ?? "5194";
const base = "http://localhost:" + port + "/api/runs";
const rows = require("./tilesim-parameter-matrix-final.json").filter(x => x.error?.includes?.("timed out after 300 seconds"));
const seed = require("./tilesim-round3.json").find(x=>x.case==="single device llama3-8b prefill").input;
const results = [];
function makeInput(p) {
  const v = structuredClone(seed);
  v.run_name = "release-timeout-retest-" + p.id;
  v.fidelity_policy = "des";
  const {runtime_trace:t,topology:wrap}=v.custom_inputs;
  delete wrap.workload;
  const g=wrap.topology;
  g.devices=Array.from({length:p.tp},(_,j)=>({device_id:"gpu"+j,device_type:"GPU",group_id:"node0"}));
  const members=g.devices.map(d=>d.device_id);
  g.domains[0].member_devices=members;
  g.domains.length=1;
  g.module_bindings.length=1;
  g.links=members.flatMap((src_device,j)=>members.slice(j+1).map(dst_device=>({link_id:src_device+"-"+dst_device,src_device,dst_device,domain_id:"su0",bandwidth_gbps:450,latency_us:0.8})));
  Object.assign(t.policy,{kv_capacity_tokens:65536,initial_kv_tokens:0,max_active_requests:16,max_batch_size:4,batch_scheduler:"decode_priority",kv_fragmentation_overhead:0,kv_admission_watermark:1});
  t.requests=Array.from({length:p.count},(_,j)=>{
    const phase=p.phase==="mixed"?(j%2?"prefill":"decode"):p.phase;
    return {request_id:"r"+j,model_id:"llama3-8b",arrival_time_ps:j*1000,phase,prompt_tokens:128,decode_tokens:phase==="decode"?4:0,kv_tokens:128,priority_class:j%3,tp_degree:p.tp,participants:members,message_size_bytes:262144,collective_type:phase==="decode"?"AllReduce":"AllGather"};
  });
  return v;
}
const delay = ms => new Promise(r => setTimeout(r, ms));
async function run(p) {
  const start=Date.now();
  const r=await fetch(base,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":"release-qa-"+p.id},body:JSON.stringify(makeInput(p))});
  const {run_id,error}=await r.json();
  if(!run_id) return {id:p.id,http:r.status,error};
  const url=base+"/"+run_id;
  for(let i=0;i<350;i++){
    const s=await fetch(url).then(r=>r.json());
    if(["completed","failed","cancelled"].includes(s.status)) return {id:p.id,tp:p.tp,count:p.count,phase:p.phase,run_id,status:s.status,seconds:(Date.now()-start)/1000,completed:s.digest?.completed_request_count,failure_code:s.failure_code,error:s.error?.slice(-140)};
    await delay(1000);
  }
  return {id:p.id,run_id,status:"client_timeout"};
}
let n=0; Promise.all(Array.from({length:3},async()=>{while(n<rows.length){
  const p=rows[n++];let result;try{result=await run(p);}catch(e){result={id:p.id,error:e.message};}
  results.push(result);fs.writeFileSync("tmp/tilesim-release-timeout-retest.json",JSON.stringify(results,null,2)+"\n");
  console.log(result);
}})).catch(e=>{console.error(e);process.exitCode=1;});
