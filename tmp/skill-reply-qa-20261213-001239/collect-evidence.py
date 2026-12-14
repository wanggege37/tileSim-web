import pathlib, subprocess, json, os, time, uuid
from concurrent.futures import ThreadPoolExecutor
qa=pathlib.Path(__file__).parent
dst=qa/'evidence'
dst.mkdir(exist_ok=True)
cli=qa/'kit'/'tilesim-cli'/'tools'/'tilesim-cli'/'tilesim.mjs'
base='http://10.26.65.251:5175'
def cmd(*args,payload=None,url=base,ok=True):
 p=subprocess.run(['node',str(cli),'--base-url',url,*args],input=json.dumps(payload).encode() if payload is not None else None,capture_output=True,timeout=100,creationflags=subprocess.CREATE_NO_WINDOW)
 if ok and p.returncode: raise RuntimeError(p.stderr.decode('utf-8')[:700]+p.stdout.decode('utf-8')[:700])
 data=json.loads(p.stdout.decode('utf-8')) if p.stdout else None
 return data if ok else {'exit_code':p.returncode,'stdout':data,'stderr':p.stderr.decode('utf-8')}
def evidence(id):
 s=cmd('run','get','--run-id',id)
 report=cmd('report','list','--run-id',id)['reports']['run']
 artifact=cmd('artifact','get','--run-id',id,'--artifact-id','runtime-summary')
 profile=report['multi_granularity_profile']
 resolved=report['resolved_fidelity_profile']
 return {'run':{k:s.get(k) for k in ('run_id','status','scenario_id','fidelity_policy','overrides')},'reports':{'run':{k:report.get(k) for k in ('status','summary','cause','completeness')}},'runtime-summary':{k:artifact[k] for k in ('complete_events','arrival_events')},'des':{k:profile.get(k) for k in ('requested_tier','des_completion_state','des_contract_state')},'resolution':{k:resolved.get(k) for k in ('claim_scope_summary','has_downgrades','has_fallbacks','has_not_covered')}}
def create(batch,case):
 payload={'scenario_id':'s1_des_example','fidelity_policy':'des','run_name':f'Skill reply QA {case} batch {batch}','overrides':{'runtime':{'max_batch_size':batch}}}
 if case=='single':payload['overrides']['runtime'].update(kv_capacity_tokens=8192,batch_scheduler='fifo')
 val=cmd('experiment','validate','--input','-',payload=payload)
 assert val['valid']
 key='skill-reply-qa-'+uuid.uuid4().hex
 create=cmd('run','create','--input','-','--idempotency-key',key,payload=payload)
 rid=create['run_id']
 print(case,batch,rid,flush=True)
 cmd('run','wait','--run-id',rid,'--timeout','100')
 data=evidence(rid)
 data['submitted_request']=payload
 return data
def replay(data,case):
 path=dst/(case+'-replay.json')
 d=cmd('replay','read','--run-id',data['run']['run_id'],'--output',str(path))
 return {k:d['artifact'].get(k) for k in ('bytes','sha256','content_status')}|{'output':d['output'],'verified':True}
def write(name,obj):
 (dst/(name+'.json')).write_text(json.dumps(obj,ensure_ascii=False,indent=2),encoding='utf-8')
def read():
 d=evidence('run-20261211-172235-b06eaaf0')
 d['replay']=replay(d,'read')
 write('read',d)
def edge():
 payload={'scenario_id':'s1_des_example','fidelity_policy':'des','overrides':{'runtime':{'max_batch_size':65,'kv_capacity_tokens':128,'batch_scheduler':'fifo'}}}
 write('invalid',{'payload':payload,'result':cmd('experiment','validate','--input','-',payload=payload,ok=False)})
 write('offline',cmd('site','doctor','--timeout','4',url='http://127.0.0.1:5175',ok=False))
def live():
 d=create(4,'single')
 d['replay']=replay(d,'single')
 write('single',d)
 write('compare',[create(b,'compare') for b in (1,4)])
def main():
 with ThreadPoolExecutor(max_workers=3) as e:
  for t in (e.submit(read),e.submit(edge),e.submit(live)):t.result()
if __name__=='__main__':main()
