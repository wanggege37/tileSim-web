const rows=require("./tilesim-high-card-results.json"),fs=require("node:fs"),assert=require("node:assert/strict");
const root="http://localhost:5191/api/runs", delay=ms=>new Promise(r=>setTimeout(r,ms));
const variants=[];
for(const id of [8,22,25,48]){
 for(const variant of ["original","single_domain","cross_des"]){
  const input=structuredClone(rows.find(x=>x.id===id).input), g=input.custom_inputs.topology.topology;
  input.run_name="high-card-control-"+id+"-"+variant;
  if(variant==="single_domain"){
   for(const dev of g.devices)dev.group_id="group0";
   for(const edge of g.links)edge.domain_id="su0";
   g.domains.length=1;g.module_bindings.length=1;
  }
  if(variant==="cross_des"){
   g.domains[1].default_fidelity="des";
  }
  variants.push({id,variant,input});
 }
}
(async()=>{const results=[];for(const item of variants){
 const t=Date.now();
 const r=await fetch(root,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":"r5-control-"+item.id+"-"+item.variant},body:JSON.stringify(item.input)});
 const b=await r.json();const out={...item,http:r.status,run_id:b.run_id,error:b.error};
 if(b.run_id){const u=root+"/"+b.run_id; for(let i=0;i<380;i++){
  const state=await fetch(u).then(r=>r.json());
  if(["completed","failed","cancelled"].includes(state.status)){out.state=state.status;out.error=state.error;break;}await delay(850);
 }
 const reports=await fetch(u+"/reports").then(r=>r.json());out.fabric=reports.reports?.run?.summary?.fabric_record_count;
 if(out.state==="completed")assert.ok(out.fabric>0);
 }
 out.seconds=(Date.now()-t)/1000;
 results.push(out);fs.writeFileSync("tmp/tilesim-high-card-controls.json",JSON.stringify(results,null,2)+"\n");
 console.log(out.id,out.variant,out.http,out.state,out.fabric,String(out.error?.message??out.error??"").slice(-190));
}})().catch(e=>{console.error(e);process.exitCode=1;});
