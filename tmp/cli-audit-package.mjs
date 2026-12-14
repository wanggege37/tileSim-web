import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
const folder=path.resolve("tmp/cli-audit-packages/package-001");
fs.mkdirSync(folder,{recursive:true});
const put=(name,body)=>{
 const bytes=Buffer.from(typeof body==="string"?body:JSON.stringify(body));
 fs.writeFileSync(path.join(folder,name),bytes);
 return {path:name,sha256:createHash("sha256").update(bytes).digest("hex")};
};
const provenance={source_mode:"synthetic_trace",calibration_level:"uncalibrated",allowed_claim_scope:"exploratory",source_id:"cli-audit",generation_path:"unit-test",capture_or_generation_time:"deterministic-test",upstream_tooling:"cli-audit"};
provenance.notes=["Synthetic fixture for CLI acceptance"];
const trace=JSON.parse(fs.readFileSync("../tileSim/docs/examples/s1_runtime_trace.json"));
trace.trace_provenance={...provenance,trace_kind:"s1_runtime"};
const roles=["request","batch","iteration","tile_execution","kv_cache","network_flow"];
const manifest={schema_version:"tilesim.trace_package.v1alpha1",package_id:"package-001",producer:{name:"cli-audit",version:"1"},identity:{experiment_id:"exp-001",physical_run_id:"run-001"},upstream_manifest:put("upstream_manifest.json",{schema_version:"1.0",type:"canonical_trace_manifest"}),trace_provenance:{...provenance,trace_kind:"trace_package"},entry_trace:{boundary:"S1",trace_kind:"s1_runtime",...put("entry_s1_runtime.json",trace)},artifacts:roles.map(role=>({semantic_role:role,...put(role+".jsonl",JSON.stringify({semantic_role:role,experiment_id:"exp-001",record_id:role+"-001"})+"\n")}))};
put("trace_package.json",manifest);
