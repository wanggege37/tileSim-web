const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const seed = require("./tilesim-round3.json").find(x => x.case === "single device llama3-8b prefill").input;
const root = "http://localhost:5191/api/runs";
const prefix = "r5-high-cards-" + Date.now();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const cases = [];
for (const cards of [12, 16, 24, 32, 48, 64, 96, 128]) {
  cases.push({group:"full", cards, tp:cards, reqs:1, fidelity:"default"});
  if (cards <= 64) cases.push({group:"full", cards, tp:cards, reqs:1, fidelity:"des", phase:"decode"});
}
for (const cards of [17, 31, 65, 127, 256, 512, 1024]) {
  for (const tp of [1, 2, 8]) cases.push({group:"subset", cards, tp, reqs:4, fidelity:"default", placement:tp===1?"local":"spread"});
}
for (const [cards,tp] of [[16,8],[33,7],[64,4],[128,4],[256,2],[1024,1]]) {
  for (const reqs of [16,64]) cases.push({group:"burst",cards,tp,reqs,phase:"mixed",placement:"rotate",fidelity:"default"});
}
for (const style of ["ring", "line", "disconnected", "slow_cross", "zero_latency", "reverse_order"]) {
  cases.push({group:"topology",cards:33,tp:8,reqs:2,style,placement:"spread",fidelity:"default"});
}
for (const [bad, expected] of [
  ["missing_device","reject"],["duplicate_participant","reject"],["tp_mismatch","reject"],
  ["duplicate_device","reject"],["orphan_link","reject"],["over_device_limit","reject"],
  ["negative_bandwidth","reject"],
]) cases.push({group:"validation",cards:bad==="over_device_limit"?1025:33,tp:8,reqs:2,bad,expected,fidelity:"default"});
for (const [tp,reqs,bytes] of [[12,2,0],[12,2,1],[12,2,1048576],[32,2,1],[32,2,1048576],
                              [12,1,1024],[16,1,1024]]) {
  cases.push({group:"message",cards:tp,tp,reqs,bytes,fidelity:"default"});
}

function makeInput(p, id) {
  const v=structuredClone(seed);
  const {runtime_trace:trace,topology:wrap}=v.custom_inputs;
  delete wrap.workload;
  const topo=wrap.topology;
  v.run_name="high-card-qa-"+id;
  v.fidelity_policy=p.fidelity;
  topo.devices=Array.from({length:p.cards},(_,i)=>({device_id:"gpu"+i,device_type:"GPU",group_id:"group"+Math.floor(i/32)}));
  const ids=topo.devices.map(d=>d.device_id);
  const up=topo.domains[0], out=topo.domains[1];
  up.member_devices=ids;
  out.member_devices=ids;
  topo.links=[];
  function link(i,j,cross=false){
    const slow=p.style==="slow_cross" && cross;
    topo.links.push({link_id:"edge-"+i+"-"+j,src_device:ids[i],dst_device:ids[j],
      domain_id:cross?"so0":"su0",bandwidth_gbps:slow?1:cross?100:450,
      latency_us:p.style==="zero_latency"?0:slow?60:cross?3:0.8});
  }
  if (p.style==="slow_cross" || p.style==="disconnected") {
    for(let i=1;i<p.cards;i++) if(i%8!==0) link(i-1,i);
    if(p.style==="slow_cross")for(let i=8;i<p.cards;i+=8) link(0,i,true);
  } else if (["ring","line"].includes(p.style)) {
    for(let i=1;i<p.cards;i++) link(i-1,i,i%32===0);
    if (p.style==="ring")link(0,p.cards-1,true);
  } else {
    for(let i=1;i<p.cards;i++) link(0,i,i>=32);
  }
  Object.assign(trace.policy,{kv_capacity_tokens:65536,initial_kv_tokens:0,max_active_requests:16,
    max_batch_size:4,kv_fragmentation_overhead:0,kv_admission_watermark:1});
  trace.requests=Array.from({length:p.reqs},(_,j)=>{
    const phase=p.phase==="mixed"?(j%2?"prefill":"decode"):p.phase??"prefill";
    let participants=ids.slice(0,p.tp);
    if(p.placement==="spread")participants=Array.from({length:p.tp},(_,k)=>ids[Math.floor(k*(p.cards-1)/Math.max(1,p.tp-1))]);
    if(p.placement==="rotate")participants=Array.from({length:p.tp},(_,k)=>ids[(Math.floor(j*p.cards/p.reqs)+k)%p.cards]);
    if(p.style==="reverse_order")participants.reverse();
    return {request_id:"r"+j,model_id:"llama3-8b",arrival_time_ps:p.group==="burst"?0:j*1000,
      phase,prompt_tokens:32,decode_tokens:phase==="decode"?1:0,kv_tokens:64,priority_class:j%3,
      tp_degree:p.tp,participants,message_size_bytes:p.bytes??(p.tp===1?0:4096),
      ...(p.tp===1?{}:{collective_type:phase==="decode"?"AllReduce":"AllGather"})};
  });
  const q=trace.requests[0];
  if(p.bad==="missing_device")q.participants[0]="missing-gpu";
  if(p.bad==="duplicate_participant")q.participants[1]=q.participants[0];
  if(p.bad==="tp_mismatch")q.tp_degree=7;
  if(p.bad==="duplicate_device")topo.devices.at(-1).device_id="gpu0";
  if(p.bad==="orphan_link")topo.links[0].dst_device="missing-link-end";
  if(p.bad==="negative_bandwidth")topo.links[0].bandwidth_gbps=-1;
  return v;
}
const fetchApi=(url,options={})=>fetch(url,{...options,signal:AbortSignal.timeout(30000)});
async function run(p,id){
  const input=makeInput(p,id), start=performance.now();
  const row={id,...p,input};
  try {
    let response, body;
    for(let retry=0;retry<300;retry++){
      response=await fetchApi(root,{method:"POST",headers:{"Content-Type":"application/json",
        "Idempotency-Key":prefix+"-"+id},body:JSON.stringify(input)});
      body=await response.json();
      if(response.status!==429)break;
      await delay(1000);
    }
    row.http=response.status;
    if(response.status!==202){
      row.error=body.error;
      row.result=p.bad&&response.status===400?"expected_rejection":"submit_failure";
      return row;
    }
    row.run_id=body.run_id;
    const u=root+"/"+row.run_id;
    let state;
    for(let i=0;i<410;i++){
      state=await fetchApi(u).then(r=>r.json());
      if(["completed","failed","cancelled"].includes(state.status))break;
      await delay(900);
    }
    row.seconds=Math.round((performance.now()-start)/10)/100;
    row.state=state.status;
    row.failure_code=state.failure_code;
    if(state.status!=="completed"){
      row.result=state.status==="failed"?"run_failure":"harness_error";
      row.error=state.error;
      const [events,manifest]=await Promise.all(["/events","/artifacts"].map(s=>fetchApi(u+s)));
      row.terminal=events.ok&&new RegExp('"status"\\s*:\\s*"'+state.status+'"').test(await events.text());
      row.artifact_count=manifest.ok?(await manifest.json()).artifacts.length:null;
      return row;
    }
    const [rr,ar,sr]=await Promise.all(["/reports","/artifacts","/events"].map(s=>fetchApi(u+s)));
    for(const r of [rr,ar,sr]) assert.equal(r.status,200);
    const [{reports},manifest,sse]=await Promise.all([rr.json(),ar.json(),sr.text()]);
    row.fabric=reports.run.summary.fabric_record_count;
    row.latency_us=reports.run.summary.end_to_end_latency_us;
    row.completed=reports.metrics.summary.completed_request_count;
    row.fidelity_state=reports.run.multi_granularity_profile.des_contract_state;
    row.report_status=reports.run.status;
    row.partitioned=manifest.artifacts.find(a=>a.artifact_id==="week8-run-evidence")?.content_status;
    row.terminal=/"status"\s*:\s*"completed"/.test(sse);
    row.rejected_artifacts=manifest.rejected_artifacts;
    assert.ok(row.terminal,"completed SSE");
    assert.equal(row.completed,p.reqs,"completed requests");
    assert.equal(reports.metrics.request_metrics.length,p.reqs,"reported requests");
    assert.ok(Number.isFinite(row.latency_us)&&row.latency_us>=0,"latency");
    assert.ok(p.tp===1?row.fabric===0:row.fabric>0,"network record count");
    assert.deepEqual(manifest.rejected_artifacts,[]);
    row.hashes=0;
    for(const a of manifest.artifacts){
      const r=await fetchApi(u+"/files/"+a.artifact_id);
      assert.equal(r.status,200,a.artifact_id);
      const bytes=Buffer.from(await r.arrayBuffer());
      assert.equal(bytes.length,a.bytes,a.artifact_id);
      assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"),a.sha256,a.artifact_id);
      row.hashes++;
    }
    row.result=p.bad?"accepted_invalid":"pass";
  } catch(e) {
    row.result=row.state==="completed"?"evidence_failure":"harness_error";
    row.error=String(e.message);
  }
  return row;
}
const results=[];
const lo=Number(process.env.TILESIM_QA_START??0),hi=Number(process.env.TILESIM_QA_END??cases.length);
const workers=Number(process.env.TILESIM_QA_WORKERS??3);
const output=process.env.TILESIM_QA_OUTPUT??"tmp/tilesim-high-card-results.json";
let next=lo;
const active=[];
Promise.all(Array.from({length:workers},async()=>{
  while(next<Math.min(hi,cases.length)){
    const i=next++;
    const row=await run(cases[i],i);
    results.push(row);
    fs.writeFileSync(output,JSON.stringify(results.sort((a,b)=>a.id-b.id),null,2)+"\n");
    console.log(i+1,cases.length,row.group,row.cards,row.tp,row.reqs,row.result,row.run_id??"",row.seconds??"",String(row.error?.message??row.error??"").slice(-160));
  }
})).catch(e=>{console.error(e);process.exitCode=1;});
