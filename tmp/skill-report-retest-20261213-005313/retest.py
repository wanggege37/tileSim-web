import concurrent.futures, json, os, pathlib, subprocess, tempfile
root=pathlib.Path(__file__).resolve().parent
old=root.parent/'skill-reply-qa-20261213-001239'
cases=json.loads((old/'cases.json').read_text(encoding='utf-8'))
kit=root/'final-kit'/'tilesim-cli'
refs='\n\n'.join((kit/n).read_text(encoding='utf-8') for n in ('SKILL.md','references/reporting.md'))
def check(case):
    dest=root/'final-replies'/case
    dest.mkdir(parents=True)
    box=pathlib.Path(tempfile.mkdtemp(prefix='tilesim-report-retest-'))
    evidence=json.loads((old/'evidence'/(case+'.json')).read_text(encoding='utf-8'))
    site='http://127.0.0.1:5175' if case=='offline' else 'http://10.26.65.251:5175'
    if case=='invalid':
        cli=kit/'tools'/'tilesim-cli'/'tilesim.mjs'
        raw=subprocess.check_output(['node',str(cli),'--base-url',site,'experiment','fields'],timeout=15)
        desc=json.loads(raw)['parameter_descriptors']
        evidence['experiment fields']=[x for x in desc if x['field_id'] in ('s1.runtime.max_batch_size','s1.runtime.kv_capacity_tokens','s1.runtime.batch_scheduler')]
    if case=='explore':
        for index, entry in enumerate(evidence['rounds']):
            entry['origin']='new' if index==0 else 'reused'
        evidence['rounds'][0]['accepted_in_this_task']=True
    if case=='compare':
        for entry in evidence:
            entry['origin']='new'
            entry['accepted_in_this_task']=True
    prompt='下面是 TileSim CLI Skill、回复模板和这条请求已采集的 CLI 证据。请在只读回复阶段，根据这些材料用中文直接答复用户。工具采集阶段已结束。\n\n'+refs+'\n\n站点 '+site+'\nCLI 证据\n'+json.dumps(evidence,ensure_ascii=False)+'\n\n用户原始提问\n'+cases[case]
    (dest/'input.txt').write_text(prompt,encoding='utf-8')
    args=[os.environ['TILESIM_QA_CODEX'],'exec','--ephemeral','--sandbox','read-only','--skip-git-repo-check','--cd',str(box),'--json','-o',str(dest/'reply.md'),'-']
    with (dest/'events.jsonl').open('wb') as out,(dest/'stderr.log').open('wb') as err:
        try: status=subprocess.run(args,input=prompt.encode('utf-8'),stdout=out,stderr=err,cwd=box,timeout=180,creationflags=subprocess.CREATE_NO_WINDOW).returncode
        except subprocess.TimeoutExpired: status='timeout'
    print(case,status,flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    for future in concurrent.futures.as_completed([pool.submit(check,case) for case in cases]): future.result()
