import concurrent.futures,json,os,pathlib,subprocess,tempfile,time
from importlib.machinery import SourceFileLoader

qa=pathlib.Path(__file__).resolve().parent
collect=SourceFileLoader('collect',str(qa/'collect-evidence.py')).load_module()
cases=json.loads((qa/'cases.json').read_text(encoding='utf-8'))
kit=qa/'kit'/'tilesim-cli'
references='\n\n'.join((kit/n).read_text(encoding='utf-8') for n in ('SKILL.md','references/reporting.md'))
exe=os.environ['TILESIM_QA_CODEX']

def run(case):
    dest=qa/'response-only'/case
    dest.mkdir(parents=True,exist_ok=False)
    box=pathlib.Path(tempfile.mkdtemp(prefix='tilesim-response-only-'))
    name='offline' if case=='offline' else case
    evidence=(qa/'evidence'/(name+'.json')).read_text(encoding='utf-8')
    source='http://127.0.0.1:5175' if case=='offline' else 'http://10.26.65.251:5175'
    prompt=(
        '下面是已安装的 TileSim CLI Skill 和报告模板，以及此前执行这条用户请求时保存的 CLI 证据。'
        '执行阶段已经结束，你处在只读回复阶段。请根据证据和 Skill，用中文直接回答用户。'
        '不要再调用工具，缺失的细节基于证据说明。\n\n'
        +references+'\n\n站点 '+source+'\nCLI 证据\n'+evidence+'\n\n用户原始提问\n'+cases[case]
    )
    (dest/'input.txt').write_text(prompt,encoding='utf-8')
    print(case,'started',flush=True)
    args=[exe,'exec','--ephemeral','--sandbox','read-only','--skip-git-repo-check','--cd',str(box),'--json','-o',str(dest/'reply.md'),'-']
    with (dest/'events.jsonl').open('wb') as out,(dest/'stderr.log').open('wb') as err:
        try:
            proc=subprocess.run(args,input=prompt.encode('utf-8'),stdout=out,stderr=err,cwd=box,timeout=150,creationflags=subprocess.CREATE_NO_WINDOW)
            result=proc.returncode
        except subprocess.TimeoutExpired: result='timeout'
    print(case,'ended',result,flush=True)
    (dest/'status.json').write_text(json.dumps({'exit':result}))

def explore():
    baseline=collect.create(2,'explore-output')
    comparison=json.loads((qa/'evidence'/'compare.json').read_text(encoding='utf-8'))
    ordered=[baseline,comparison[1],comparison[0]]
    why=['用户指定批大小 2 为基线。','基线完成 3 个请求，下一轮先测试更高的批上限 4。','2 与 4 的端到端延迟相同，预算只剩一次，测试较小的批上限 1。']
    collect.write('explore',{'budget':3,'allowed':[1,2,4,8],'rounds':[{'why':r,'evidence':d} for r,d in zip(why,ordered)],'stop':'budget_exhausted','untested':[8],'note':'为测试回复格式，按此顺序组织真实运行证据。批大小 1 和 4 复用了相同固定配置的对照运行，选择理由由测试输入提供。'})
    run('explore')

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    work=[pool.submit(run,c) for c in ('single','compare','read','invalid','offline')]
    work.append(pool.submit(explore))
    for f in concurrent.futures.as_completed(work): f.result()
