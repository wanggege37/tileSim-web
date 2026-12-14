import concurrent.futures, json, os, pathlib, subprocess, tempfile, time
QA=pathlib.Path(__file__).resolve().parent
KIT=QA/'kit'/'tilesim-cli'
CASES=json.loads((QA/'cases.json').read_text(encoding='utf-8'))
CODEX=os.environ['TILESIM_QA_CODEX']
REMOTE='http://10.26.65.251:5175'

def worker(case):
    box=pathlib.Path(tempfile.mkdtemp(prefix=f'tilesim-sandbox-{case}-'))
    result=QA/case
    result.mkdir(exist_ok=False)
    install=subprocess.run(['node',str(QA/'kit'/'install.mjs'),'--skills-dir',str(box/'.agents'/'skills')],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,encoding='utf-8',errors='replace',creationflags=subprocess.CREATE_NO_WINDOW,timeout=45)
    (result/'install.log').write_text(install.stdout,encoding='utf-8')
    if install.returncode: raise RuntimeError(f'{case}: Skill install failed')
    skill=box/'.agents'/'skills'/'tilesim-cli'/'SKILL.md'
    prompt=f'请使用已安装的 TileSim CLI Skill 完成我的任务。Skill 路径：{skill}。\n'
    if case!='offline':
        prompt+=f'站点地址是 {REMOTE}。\n'
    prompt+='\n'+CASES[case]
    (result/'query.txt').write_text(prompt,encoding='utf-8')
    (result/'workspace.txt').write_text(str(box),encoding='utf-8')
    args=[CODEX,'-a','never','exec','--ephemeral','--sandbox','workspace-write','--skip-git-repo-check','--cd',str(box),'-c','sandbox_workspace_write.network_access=true','--json','-o',str(result/'reply.md'),'-']
    started=time.monotonic()
    print(f'{case} started',flush=True)
    env=os.environ.copy()
    env.pop('TILESIM_BASE_URL',None)
    with (result/'events.jsonl').open('wb') as out,(result/'stderr.log').open('wb') as err:
        try:
            p=subprocess.run(args,input=prompt.encode('utf-8'),stdout=out,stderr=err,cwd=box,env=env,timeout=280,creationflags=subprocess.CREATE_NO_WINDOW)
            code=p.returncode
        except subprocess.TimeoutExpired:
            code='timeout'
    evidence=[str(p.relative_to(box)) for p in box.rglob('*') if p.is_file() and '.agents' not in p.relative_to(box).parts]
    (result/'status.json').write_text(json.dumps({'exit':code,'elapsed_s':round(time.monotonic()-started,1),'files':evidence},indent=2),encoding='utf-8')
    print(f'{case} ended: {code}',flush=True)
    return code

def writes():
    for name in ('single','compare','explore'):
        worker(name)

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    for f in concurrent.futures.as_completed([pool.submit(writes)]+[pool.submit(worker,name) for name in ('offline','invalid','read')]):
        f.result()
