import concurrent.futures,json,os,pathlib,subprocess,sys,tempfile,time
qa=pathlib.Path(__file__).resolve().parent
cases=json.loads((qa/'cases.json').read_text(encoding='utf-8'))
code=os.environ['TILESIM_QA_CODEX']
def worker(case):
    result=qa/'results'/case
    result.mkdir(parents=True,exist_ok=False)
    box=pathlib.Path(tempfile.mkdtemp(prefix=f'tilesim-reply-{case}-'))
    installer=subprocess.run(['node',str(qa/'kit'/'install.mjs'),'--skills-dir',str(box/'.agents'/'skills')],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=35,check=True)
    kit=box/'.agents'/'skills'/'tilesim-cli'
    prompt='请使用 TileSim CLI Skill。这个测试沙箱通过 tilesim_test 的 read_skill（path 填 SKILL.md）读取已安装的 Skill，通过 run_tilesim 调用实际 CLI，通过 save_file 保留文件。请使用这些工具而不是终端。\n'
    if case!='offline': prompt+='站点地址是 http://10.26.65.251:5175。\n'
    prompt+='\n'+cases[case]
    (result/'query.txt').write_text(prompt,encoding='utf-8')
    (result/'workspace.txt').write_text(str(box),encoding='utf-8')
    overrides={
        'approval_policy':'never',
        'mcp_servers.tilesim_test.command':sys.executable,
        'mcp_servers.tilesim_test.args':[str(qa/'broker.py'),case,str(kit),str(box)],
        'mcp_servers.tilesim_test.tool_timeout_sec':95,
        'mcp_servers.tilesim_test.default_tools_approval_mode':'approve',
    }
    args=[code,'exec','--ephemeral','--sandbox','workspace-write','--skip-git-repo-check','--cd',str(box),'--json','-o',str(result/'reply.md')]
    for k,v in overrides.items(): args+=['-c',k+'='+json.dumps(v)]
    started=time.monotonic()
    print(case,'started',flush=True)
    with (result/'events.jsonl').open('wb') as out,(result/'stderr.log').open('wb') as err:
        try:
            run=subprocess.run([*args,'-'],input=prompt.encode(),stdout=out,stderr=err,cwd=box,timeout=290,creationflags=subprocess.CREATE_NO_WINDOW)
            status=run.returncode
        except subprocess.TimeoutExpired: status='timeout'
    (result/'status.json').write_text(json.dumps({'exit':status,'seconds':round(time.monotonic()-started,2),'files':[p.name for p in box.iterdir() if p.is_file()]}))
    if (box/'calls.jsonl').exists(): (result/'calls.jsonl').write_bytes((box/'calls.jsonl').read_bytes())
    print(case,'ended',status,flush=True)
def writes():
    for c in ('single','compare','explore'): worker(c)
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    for task in concurrent.futures.as_completed([pool.submit(writes)]+[pool.submit(worker,c) for c in ('invalid','read','offline')]):
        task.result()
