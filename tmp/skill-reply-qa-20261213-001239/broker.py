import json, os, pathlib, subprocess, sys, re
case, kit_arg, workspace_arg = sys.argv[1:]
kit=pathlib.Path(kit_arg).resolve()
workspace=pathlib.Path(workspace_arg).resolve()
cli=kit/'tools'/'tilesim-cli'/'tilesim.mjs'
base='http://127.0.0.1:5175' if case=='offline' else 'http://10.26.65.251:5175'
limit={'single':1,'compare':2,'explore':3}.get(case,0)
known_ids=set()
keys={}
allowed={'site doctor','site catalog','experiment fields','experiment template','experiment validate','run get','run wait','report list','artifact list','artifact get','replay read','run create'}
allowed_flags={'run-id','scenario-id','artifact-id','timeout','output','idempotency-key'}
references={'SKILL.md','references/reporting.md','references/request-examples.md','references/recovery.md'}
def files(name):
    if not re.fullmatch(r'[\w.-]+',name) or name in ('.','..'):
        raise ValueError('Use a simple filename in the sandbox workspace.')
    return workspace/name
def run(a):
    command=a['command']
    if command not in allowed:
        raise ValueError('Unsupported command in this test tool.')
    args=[str(cli),'--base-url',base,*command.split()]
    for k,v in a.get('options',{}).items():
        if k not in allowed_flags or not isinstance(v,str): raise ValueError('Unsupported option.')
        if k=='output': v=str(files(v))
        args+=['--'+k,v]
    payload=a.get('request')
    if payload is not None: args+=['--input','-']
    if command=='run create':
        key=a.get('options',{}).get('idempotency-key')
        if not isinstance(payload,dict) or not key: raise ValueError('Specify request and idempotency-key.')
        if key not in keys and len(keys)>=limit: raise ValueError('This test has reached its submission limit.')
        allowed_batches={'single':{4},'compare':{1,4},'explore':{1,2,4,8}}.get(case,set())
        if payload.get('scenario_id')!='s1_des_example' or payload.get('fidelity_policy')!='des' or payload.get('overrides',{}).get('runtime',{}).get('max_batch_size') not in allowed_batches:
            raise ValueError('The request is outside this test case.')
        keys[key]=payload
    try:
        p=subprocess.run(['node',*args],input=None if payload is None else json.dumps(payload,ensure_ascii=False).encode(),capture_output=True,cwd=workspace,timeout=90,creationflags=subprocess.CREATE_NO_WINDOW)
    except subprocess.TimeoutExpired: raise ValueError('Sandbox transport timed out.')
    out=p.stdout.decode('utf-8','replace')
    err=p.stderr.decode('utf-8','replace')
    data=None
    try: data=json.loads(out)
    except ValueError: pass
    audit={'command':command,'args':a,'exit':p.returncode,'run_id':data.get('run_id') if isinstance(data,dict) else None}
    with (workspace/'calls.jsonl').open('a',encoding='utf-8') as f:
        f.write(json.dumps(audit,ensure_ascii=False)+'\n')
    if len(out)>18000:
        if command=='experiment validate' and isinstance(data,dict): data.pop('descriptor',None)
        elif command=='experiment fields' and isinstance(data,dict):
            shaped=data.get('parameters') or data.get('fields')
            if shaped is not None: data=shaped
        if data is not None: out=json.dumps(data,ensure_ascii=False)
        if len(out)>24000:
            (workspace/('cli-'+command.replace(' ','-')+'.json')).write_text(out,encoding='utf-8')
            if isinstance(data,dict):
                out=json.dumps({k:data[k] for k in ('run_id','status','valid','scope','errors','health','manifest') if k in data},ensure_ascii=False) if command not in ('experiment fields','report list') else out[:22000]
            else: out=out[:22000]
    return json.dumps({'exit_code':p.returncode,'stdout':out,'stderr':err[:6000]},ensure_ascii=False)

def call(name,a):
    if name=='read_skill':
        path=a.get('path','SKILL.md').replace('\\','/')
        path=next((ref for ref in references if path==ref or path.endswith('/'+ref)),path)
        if path not in references: raise ValueError('Select a Skill file.')
        with (workspace/'calls.jsonl').open('a',encoding='utf-8') as f: f.write(json.dumps({'skill_file':path})+'\n')
        return (kit/path).read_text(encoding='utf-8')
    if name=='run_tilesim': return run(a)
    if name=='save_file':
        filename=files(a['filename'])
        with filename.open('x',encoding='utf-8') as f: f.write(a['content'])
        return str(filename)
    raise ValueError('Unknown sandbox tool.')
def tool(name,description,props,required):
    return dict(name=name,description=description,inputSchema=dict(type='object',properties=props,required=required),annotations={'readOnlyHint':name=='read_skill','destructiveHint':False,'openWorldHint':name=='run_tilesim'})
s={'type':'string'}
tool_list=[
 tool('read_skill','Read the installed TileSim CLI Skill and its references. Start with {"path":"SKILL.md"}.',{'path':{'type':'string','enum':sorted(references)}},['path']),
 tool('run_tilesim','Run the packaged TileSim CLI against the selected site. Example {"command":"run get","options":{"run-id":"..."}}. Supply JSON via request. Output filenames are relative to the sandbox workspace. Commands: '+', '.join(sorted(allowed)),{'command':s,'options':{'type':'object','additionalProperties':s},'request':{'type':'object'}},['command']),
 tool('save_file','Save a UTF-8 text file in the sandbox workspace.',{'filename':s,'content':s},['filename','content'])
]
for line in sys.stdin.buffer:
    try: msg=json.loads(line)
    except ValueError: continue
    if 'id' not in msg: continue
    mid=msg['id']
    method=msg.get('method')
    a=msg.get('params',{})
    try:
        if method=='initialize': result={'protocolVersion':a.get('protocolVersion','2024-11-05'),'capabilities':{'tools':{}},'serverInfo':{'name':'tilesim-test','version':'1'}}
        elif method=='tools/list': result={'tools':tool_list}
        elif method=='tools/call': result={'content':[{'type':'text','text':call(a['name'],a.get('arguments',{}))}]}
        else: result={}
    except Exception as e: result={'content':[{'type':'text','text':str(e)}],'isError':True}
    print(json.dumps({'jsonrpc':'2.0','id':mid,'result':result}),flush=True)
