"""Build and persist a traceable summary for each backend deployment attempt."""
import hashlib
import json
import os
import re
import subprocess
import tempfile

from build import ROOT, SHA, digest, require


AREA_RULES = (
    ("运行配置", ("tilesimcli", "cli/", "app/", "config/", "examples/")),
    ("报告与指标", ("report", "metric", "artifact", "schema", "json")),
    ("拓扑与互联", ("network", "topology", "fabric", "link", "router")),
    ("设备与算子", ("device", "kernel", "operator", "gpu", "memory")),
    ("执行与回放", ("runtime", "execution", "trace", "schedule", "replay")),
    ("构建与测试", ("cmake", "test", "benchmark", "scripts/", "build")),
)


def frontend_areas(paths):
    areas = set()
    for item in paths:
        path = (item.get("path", "") + " " + item.get("previous_path", "")).lower()
        for area, needles in AREA_RULES:
            if any(needle in path for needle in needles):
                areas.add(area)
    return sorted(areas)


def capability_diff(before, after, pointer=""):
    changes = []
    if isinstance(before, dict) and isinstance(after, dict):
        for key in sorted(before.keys() | after.keys()):
            child = pointer + "/" + str(key).replace("~", "~0").replace("/", "~1")
            if key not in before:
                changes.append({"path": child, "kind": "added", "after": after[key]})
            elif key not in after:
                changes.append({"path": child, "kind": "removed", "before": before[key]})
            else:
                changes.extend(capability_diff(before[key], after[key], child))
        return changes
    if fingerprint(before) != fingerprint(after):
        return [{"path": pointer or "/", "kind": "changed", "before": before, "after": after}]
    return []



SCENARIOS = {"s1_des_example", "pd_disaggregation_example"}
REQUIRED_FEATURES = {"experiment_preview", "routed_contention", "workload_intake"}
REQUIRED_WORKLOADS = {"tilelang_model", "dense_timing", "rank_recovery", "s0_synthetic", "sealed_short",
                      "canonical_business_groups", "online_dense", "stream_delivery", "empirical_short"}
SUCCESS = {"check": "verified", "publish": "deployed", "restart": "restarted", "rollback": "rolled_back"}


def read(path):
    return json.loads(path.read_text(encoding="utf8")) if path.is_file() else {}


def optional_metadata(path):
    # Error reports must survive a missing or damaged build manifest.
    try:
        value = read(path)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def frontend_identity(root):
    path = root.parent / "current"
    meta = read(path / "candidate.json")
    # Backend-only cutovers also rewrite candidate.json and ops. Exclude both.
    lines = (path / "SHA256SUMS").read_text().splitlines()
    web = sorted(line for line in lines if line.partition("  ")[2].startswith(("bridge/", "dist/")))
    require(web, "Missing Web checksums")
    return dict(source=meta.get("web_source"), base_revision=meta.get("web_base_revision"),
                release_identity=fingerprint(web), schema_set_revision=meta["schema_set_revision"])


def followup(record, review, live, coverage):
    compat = record["compatibility"]
    if compat["state"]=="blocked":
        return "blocked"
    if not review:
        return record["frontend_impact"]["review_state"]
    if review["decision"]=="accepted":
        return "accepted"
    if (live == record["backend_revision"] == coverage.get("backend_revision")
            and compat.get("capability_revision") and compat["capability_revision"]==coverage.get("capability_revision")
            and review["task"] in coverage.get("tasks",[]) and coverage.get("tests")):
        return "covered"
    return "changes_required"


def verify_sample(root, sha, log=True):
    result = subprocess.run(["/bin/bash", root/"app/verify.sh", sha], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=300, text=True)
    evidence = []
    for line in result.stdout.splitlines():
        if line.startswith("::evidence "):
            evidence.append(json.loads(line.partition(" ")[2]))
        elif log:
            print(line, flush=True)
    result.check_returncode()
    require(len(evidence)==1 and evidence[0]["sha"]==sha, "Wrong simulation evidence")
    sample = evidence[0]
    require(isinstance(sample.get("capabilities"), dict) and set(sample["cases"]) == SCENARIOS and all(case.get("requests",0)>0 and case.get("fields")
            for case in sample["cases"].values()), "Missing simulation evidence")
    return sample


def source_tree(root, sha):
    folder = root/"artifacts"/sha/"backend"
    require(folder.is_dir(), "Missing source")
    index = {}
    for path in folder.rglob("*"):
        if path.is_file():
            with path.open("rb") as f:
                binary = b"\x00" in f.read(8192)
            index[path.relative_to(folder).as_posix()] = (digest(path), bool(path.stat().st_mode & 0o111),
                                                         binary, path.stat().st_size)
    for path, ref in read(root/"queue"/(sha+".git.json")).get("gitlinks",{}).items():
        index[path] = (ref, "gitlink", False, 0)
    return index


def source_diff(root, base, sha):
    if base == sha:
        return []
    old, new = source_tree(root,base), source_tree(root,sha)
    removed = {}
    for key in sorted(old.keys()-new.keys()):
        removed.setdefault(old[key],[]).append(key)
    changes = []
    for key in sorted(new):
        if old.get(key)==new[key]:
            continue
        row = dict(path=key, status="modified" if key in old else "added")
        if key not in old and removed.get(new[key]):
            row.update(status="renamed", previous_path=removed[new[key]].pop())
        changes.append(dict(row, binary=new[key][2], bytes=new[key][3]))
    for keys in removed.values():
        for key in keys:
            changes.append(dict(path=key,status="removed",binary=old[key][2],bytes=old[key][3]))
    return sorted(changes,key=lambda row:row["path"])


def cli_surface(root, sha):
    path = root/"artifacts"/sha/"backend/src/apps/TileSimCLI.cpp"
    if not path.is_file():
        return {}
    text = path.read_text(encoding="utf8")
    return {name: True for name in re.findall(r'(?:command\s*==\s*|get_arg\(\s*argc,\s*argv,\s*)"([-\w]+)"',text)}


def assess(root, base, sha, before, after, web):
    require(re.fullmatch(SHA,base) and re.fullmatch(SHA,sha), "Invalid revision")
    has_source = (root/"artifacts"/base/"backend").is_dir()
    paths = source_diff(root,base,sha) if has_source else []
    meta = read(root/"queue"/(sha+".git.json"))
    commits = meta.get("commits",[]) if meta.get("previous_revision")==base and sha!=base else []
    complete = base==sha or bool(commits and commits[-1]["sha"]==sha)
    changes = capability_diff(before["capabilities"],after["capabilities"]) if before else []
    web_checks = after.get("web_checks", {})
    features = web_checks.get("features", {})
    workloads = web_checks.get("workloads", {})
    missing = sorted(key for key in REQUIRED_FEATURES if features.get(key) is not True)
    failed = sorted(key for key in REQUIRED_WORKLOADS | workloads.keys() if workloads.get(key) != "passed")
    if before:
        changes.extend(capability_diff(before.get("web_checks", {}), web_checks, "/web_checks"))
    old_cli, new_cli = cli_surface(root,base), cli_surface(root,sha)
    contract = capability_diff(old_cli,new_cli,"/cli") if old_cli and new_cli else []
    if before:
        contract.extend(capability_diff(before["cases"], after["cases"],"/samples"))
    # Optional declarations cover changes that cannot be inferred from a sample's JSON types.
    def declaration(revision):
        doc = read(root/"artifacts"/revision/"backend/deploy/web-contract.json")
        if doc:
            require(doc.get("schema_version")=="tilesim.web-contract.v1" and isinstance(doc.get("fields"),dict),
                    "Invalid backend contract")
        return doc.get("fields",{}), doc.get("capabilities", {})
    (old_fields, old_caps), (fields, caps) = declaration(base), declaration(sha)
    require(isinstance(old_caps, dict) and isinstance(caps, dict), "Invalid web capabilities")
    contract.extend(capability_diff(old_caps, caps, "/web_capabilities"))
    for feature, workload in (("dense_pd_handoff", "dense_pd_handoff"), ("request_metrics_only", "dense_timing")):
        if feature in old_caps or feature in caps:
            if (caps.get(feature) != "v1" or web_checks.get("declared", {}).get(feature) != "v1"
                    or workloads.get(workload) != "passed"):
                missing.append(feature)
    require(all(isinstance(field,dict) and field.get("type") for field in fields.values()), "Invalid field declaration")
    conflicts = []
    for name, field in fields.items():
        prefix = "metrics.request_metrics[]."
        if not name.startswith(prefix):
            continue
        key = name[len(prefix):]
        expected = {"uint64":"int","boolean":"bool","string":"str"}.get(field["type"])
        for case, evidence in after["cases"].items():
            actual = evidence["fields"].get(key)
            if (not actual and field.get("required")) or (actual and expected and actual != [expected]):
                conflicts.append(dict(path="/samples/"+case+"/fields/"+key,kind="mismatch",
                                      before=field,after=actual))
    contract.extend(conflicts)
    for name in sorted(old_fields.keys() | fields.keys()):
        old, new = old_fields.get(name), fields.get(name)
        if fingerprint(old) != fingerprint(new):
            contract.append(dict(path="/declared/"+name, before=old, after=new,
                                 kind="removed" if new is None else "added" if old is None else "changed"))
    blocked, review, optional = [], [], []
    if missing:
        blocked.append("前端依赖不可用 " + "、".join(missing))
    if failed:
        blocked.append("工作负载未通过 " + "、".join(failed))
    for item in contract + changes:
        path, kind = item["path"], item["kind"]
        if kind=="mismatch":
            blocked.append(path)
        elif path.startswith("/web_capabilities/"):
            review.append(path)
        elif path.startswith("/declared/"):
            if not old_fields:
                review.append("首次引入字段声明")
            elif kind=="added" and item["after"].get("required") is False:
                optional.append(path)
            else:
                blocked.append(path)
        elif path.startswith("/cli/") and kind=="removed":
            review.append(path)
        elif "/fields/" in path and kind!="added":
            blocked.append(path)
        elif kind=="added":
            optional.append(path)
        else:
            review.append(path)
    sensitive = [name for item in paths for name in (item["path"],item.get("previous_path","")) if name
                 and not (name.lower().endswith((".md",".rst")) or name.startswith(("tests/","test/")))]
    if not has_source:
        review.append("缺少在服源文件")
    if not old_cli or not new_cli:
        review.append("CLI 参数对照不完整")
    if not before or not complete:
        review.append("基线或提交范围不完整")
    if sensitive and not contract and not changes:
        review.append("实现或资源发生变化，需确认未覆盖的语义")
    state = ("blocked" if blocked else "review_required" if review else
             "compatible_with_new_optional_capability" if optional else "compatible")
    areas = frontend_areas(paths)
    if any("/fields/" in item["path"] or item["path"].startswith("/declared/") for item in contract):
        areas = sorted(set(areas) | {"报告与指标","助手与 Skill"})
    if failed or missing or changes or any(item["path"].startswith("/cli") for item in contract):
        areas = sorted(set(areas) | {"运行配置"})
    revision = fingerprint([new_cli, fields, after["capabilities"], after["cases"], web_checks])
    binding = fingerprint([base,sha,web,before,after,contract,changes,paths,state,complete,revision])
    return dict(changed_paths=paths if has_source else None, commits=commits, complete=complete,
                capability_revision=revision, capability_changes=changes,
                contract_changes=contract, binding=binding, state=state, areas=areas,
                comparison="baseline_unavailable" if not before else "changed" if changes else "unchanged",
                reason="、".join(list(dict.fromkeys(blocked or review or optional))[:5]) or "已检查范围内未发现接口差异")


def allowed(c,job,root):
    result = job["assessment"]
    if result["state"]=="blocked":
        return "接口或前端依赖检查未通过，请查看任务详情"
    row = c.execute("SELECT decision FROM release_reviews WHERE binding=%s ORDER BY id DESC LIMIT 1",
                    (result["binding"],)).fetchone()
    if row and row["decision"]=="changes_required":
        return "审阅要求先完成前端改造"
    if result["state"]!="review_required":
        return ""
    if row and row["decision"]=="accepted":
        return ""
    if job["actor"]=="auto" and not (root/"enforce-review").exists():
        return ""
    return "请在任务详情中审阅此版本的验证结果"


def build_record(job, state, note, root=None):
    root = root or ROOT
    sha, base = job["sha"], job.get("base")
    meta = optional_metadata(root/"queue"/(sha+".git.json"))
    manifest = optional_metadata(root/"artifacts"/sha/"verified-backend.json")
    result = job.get("assessment",{})
    sample = job.get("sample",{})
    cases = sample.get("cases",{})
    verified = sample.get("sha")==sha and set(cases)==SCENARIOS and "capabilities" in sample
    web = job.get("web",{})
    log = root/"logs"/f"{job['id']}.log"
    paths = result.get("changed_paths",meta.get("changed_paths") if meta.get("previous_revision")==base else None)
    commits = result.get("commits",meta.get("commits",[]) if meta.get("previous_revision")==base else [])
    status = result.get("state","not_assessed")
    count = job.get("ctest")
    live = optional_metadata(root.parent/"current/candidate.json").get("backend_revision")
    return {
        "schema_version":"tilesim.backend.release-record.v1", "branch":"main",
        "backend_revision":sha,"previous_backend_revision":base,
        "commit_range":{"base":base,"head":sha,"complete":result.get("complete",False)},
        "commits":commits,"changed_paths":paths,"paths_verified":result.get("changed_paths") is not None,
        "contract_changes":result.get("contract_changes",[]),"capability_changes":result.get("capability_changes",[]),
        "artifacts":{"source_archive_sha256":manifest.get("source_archive_sha256"),
                     "tilesim_cli_sha256":manifest.get("tilesim_cli_digest"),
                     "ctest_report_sha256":manifest.get("ctest_sha256"),
                     "runtime_capabilities_sha256":fingerprint(sample["capabilities"]) if verified else None},
        "compatibility":{"bridge_schema_set_revision":web.get("schema_set_revision"),
                         "frontend_release_identity":web,"state":status,
                         "runtime_capability_comparison":result.get("comparison","not_run"),
                         "capability_revision":result.get("capability_revision"),"binding":result.get("binding"),"checks":cases},
        "frontend_impact":{"areas":result.get("areas",frontend_areas(paths or [])),
                           "reason":result.get("reason","验证未完成"),"review_state":"pending" if status not in
                           ("compatible","not_assessed") else "not_required"},
        "validation":{"ctest":{"passed":count,"failed":0 if count else None,"skipped":0 if count else None},
                      "simulation_smoke":{"state":"passed" if verified else "incomplete","cases":sorted(cases)},
                      "web_checks":sample.get("web_checks"),
                      "bridge_contract":"sampled" if verified else "not_run","frontend":"not_run"},
        "deployment":{"state":SUCCESS[job["action"]] if state=="success" else state,
                      "job_id":job["id"],"action":job["action"],"actor":job["actor"],"note":note,
                      "live":live,"phase":job.get("phase"),"started":job.get("started"),"finished":job.get("finished"),
                      "log":{"path":f"logs/{job['id']}.log","sha256":digest(log) if log.is_file() else None}}
    }


def persist_record(job,state,note,root=None):
    root = root or ROOT
    record = build_record(job,state,note,root)
    directory = root/"records"
    directory.mkdir(mode=0o700,exist_ok=True)
    target = directory/f"{job['id']}.json"
    fd, temporary = tempfile.mkstemp(prefix=target.name+".",dir=directory)
    try:
        with os.fdopen(fd,"w",encoding="utf8") as stream:
            json.dump(record, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temporary,target)
    finally:
        os.unlink(temporary)
    return record
