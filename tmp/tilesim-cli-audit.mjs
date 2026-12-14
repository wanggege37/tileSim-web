import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const execute=promisify(execFile), endpoint='http://localhost:5198', rows=[], nonce='cli-audit-'+Date.now();
async function check(label,args, verify=()=>{}, code=0){
 try{
 let r;
 try{r={...await execute(process.execPath,['tools/tilesim-cli/tilesim.mjs','--base-url',endpoint,...args],{timeout:100000,maxBuffer:32e6}),code:0};}catch(error){r=error;}
 assert.equal(r.code,code,r.stderr||r.message);
 const v=args[1]==='events'?r.stdout:JSON.parse(r.stdout||r.stderr);
 verify(v);rows.push({label,pass:true});return v;
 }catch(error){rows.push({label,pass:false,error:String(error.message).slice(0,900)});}
 finally{console.log(rows.at(-1));fs.writeFileSync('tmp/tilesim-cli-audit-results.json',JSON.stringify(rows,null,2));}
}
const standard={scenario_id:'s1_des_example',fidelity_policy:'des'};
function body(name,v){const path='tmp/cli-audit-'+name+'.json';fs.writeFileSync(path,JSON.stringify(v));return ['--input',path];}
const rid=id=>['--run-id',id];
const create=(name,v=standard)=>check(name,['run','create',...body(name,v),'--idempotency-key',nonce+'-'+name],x=>assert.ok(x.run_id));
const wait=(id,expected='completed',exit=0)=>check('run wait '+expected,['run','wait',...rid(id),'--timeout','70'],x=>assert.equal(x.status,expected),exit);
for(const [group,name] of [['site','doctor'],['site','catalog'],['experiment','fields'],['trace','list'],['operator','describe'],['agent','describe'],['calibration','rules']]){
 await check(group+' '+name,[group,name,'--timeout','60'],x=>{assert.ok(Object.keys(x).length);if(name==='doctor')assert.ok(x.schema_current&&x.health.execution_ready); if(group==='trace') assert.ok(x.packages.some(p=>p.package_id==='package-001'));});
}
await check('experiment template',['experiment','template','--scenario-id','s1_des_example'],x=>assert.ok(x.runtime_trace||x.scenario_id));
await check('experiment validate',['experiment','validate',...body('valid',standard)],x=>assert.equal(x.valid,true));
await check('invalid schema',['experiment','validate',...body('invalid',{scenario_id:'unknown'})],x=>assert.equal(x.valid,false),2);
await check('trace inspect',['trace','inspect','--package-id','package-001'],x=>assert.match(JSON.stringify(x),/package-001/));
await check('unknown package',['trace','inspect','--package-id','missing-audit'],x=>assert.equal(x.http_status,404),2);
const f=JSON.parse(fs.readFileSync('tests/fixtures/operator-execution.json'));
for(const [name,execution_input] of Object.entries(f.examples))
 await check('operator validate '+name,['operator','validate',...body(name,{...standard,custom_inputs:f.custom_inputs,execution_input})],x=>assert.notEqual(x.valid,false));
for(const op of ['runWeek7CalibrationExample','runWeek7OrchestrationExample'])
 await check(op,['calibration','examples','--operation',op,'--timeout','60'],x=>assert.ok(Object.keys(x).length));
const job=await create('run-create');
if(job){
 const id=job.run_id;
 await check('create idempotent replay',['run','create',...body('idempotence',standard),'--idempotency-key',nonce+'-run-create'],v=>assert.equal(v.run_id,id));
 await wait(id);
 await check('run list',['run','list'],v=>assert.ok((Array.isArray(v)?v:v.runs).some(r=>r.run_id===id)));
 const state=await check('run get',['run','get',...rid(id)],v=>assert.equal(v.run_id,id));
 await check('run events',['run','events',...rid(id),'--last-event-id','1'],s=>assert.match(s,/id: 2/));
 await check('run events after terminal',['run','events',...rid(id),'--last-event-id','2'],s=>assert.equal(s,''));
 await check('report list',['report','list',...rid(id)],v=>assert.ok(v.reports.metrics));
 const m=await check('artifact list',['artifact','list',...rid(id)],v=>assert.equal(v.run_id,id));
 for(const a of m?.artifacts??[]) await check('artifact get '+a.artifact_id,['artifact','get',...rid(id),'--artifact-id',a.artifact_id],v=>assert.ok(v));
 const out='tmp/cli-audit-replay-'+nonce+'.json';
 await check('replay read',['replay','read',...rid(id),'--output',out],v=>assert.equal(v.artifact.artifact_id,'execution-replay'));
 await check('replay exclusive output',['replay','read',...rid(id),'--output',out],v=>assert.match(v.error,/EEXIST/),2);
 await check('run rename',['run','rename',...rid(id),...body('rename',{run_name:'CLI audit'})],v=>assert.equal(v.run_name,'CLI audit'));
 if(state) await check('run cancel terminal',['run','cancel',...rid(id),...body('cancel',{run_id:id,backend_identity:state.backend_identity,schema_set_revision:state.schema_set_revision}),'--idempotency-key',nonce+'-terminal'],v=>assert.equal(v.status,'already_terminal'));
 await check('run delete',['run','delete',...rid(id)],v=>assert.equal(v.run_id,id));
 await check('deleted run missing',['run','get',...rid(id)],v=>assert.equal(v.http_status,404),2);
}
const candidates=JSON.parse(fs.readFileSync('../tileSim/docs/examples/design_space_candidates_manifest.json'));
const design=await check('experiment design_space',['experiment','design_space',...body('design',{...standard,design_space_candidates:candidates}),'--idempotency-key',nonce+'-design'],v=>assert.ok(v.run_id));
if(design){await wait(design.run_id);await check('design-space artifact',['artifact','get',...rid(design.run_id),'--artifact-id','design-space'],x=>assert.ok(x.candidates.length));}
const pkg=await create('trace-package-run',{...standard,trace_package_id:'package-001'});
if(pkg)await wait(pkg.run_id);
const slow=JSON.parse(fs.readFileSync('tmp/tilesim-high-card-results.json')).find(x=>x.id===36).input;
const active=await create('active',slow);
if(active){
 const id=active.run_id;
 await check('wait deadline',['run','wait',...rid(id),'--timeout','0.0011'],v=>assert.equal(v.wait_timed_out,true),4);
 const state=await fetch(endpoint+'/api/runs/'+id).then(r=>r.json());
 const args=['run','cancel',...rid(id),...body('cancel-active',{run_id:id,backend_identity:state.backend_identity,schema_set_revision:state.schema_set_revision}),'--idempotency-key',nonce+'-cancel'];
 await check('run cancel active',args,v=>assert.equal(v.status,'confirmed_cancelled'));
 await check('cancel idempotent replay',args,v=>assert.equal(v.idempotent_replay,true));
 await wait(id,'cancelled',3);
 await check('delete cancelled',['run','delete',...rid(id)],v=>assert.equal(v.run_id,id));
}
process.exitCode=rows.some(r=>!r.pass)?1:0;
