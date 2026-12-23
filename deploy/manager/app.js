const $ = (id) => document.getElementById(id);
let data,
  page = "home",
  job,
  pause = false,
  busy = false;
const actions = { check: "验证", publish: "发布", rollback: "回滚", restart: "重启" };
const states = {
  queued: "排队",
  running: "执行中",
  success: "成功",
  failed: "失败",
  review_required: "等待人工审阅",
  skipped: "已跳过",
  interrupted: "中断",
};
const followLabels = {
  accepted: "已确认",
  changes_required: "需要改造",
  pending: "待跟进",
  blocked: "不兼容",
  covered: "已覆盖",
  not_required: "—",
};
const fmt = (t) => (t ? new Date(t * 1000).toLocaleString("zh-CN", { hour12: false }) : "—");
const short = (s) => s.slice(0, 10);
function node(tag, text, cls = "") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}
function table(el, headers, rows) {
  const t = node("table", ""),
    head = t.createTHead().insertRow(),
    body = t.createTBody();
  for (const h of headers) head.append(node("th", h));
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values)
      row.insertCell().append(value instanceof Node ? value : document.createTextNode(String(value ?? "—")));
  }
  el.replaceChildren(rows.length ? t : node("small", "暂无记录"));
}
function btn(label, run, admin = false) {
  const b = node("button", label, admin ? "write" : "");
  b.onclick = run;
  return b;
}
function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}
async function request(path, body) {
  const r = await fetch(path, {
    cache: "no-store",
    redirect: "error",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const payload = await r.json();
  if (r.status === 401) {
    $("gate").hidden = false;
    $("shell").hidden = true;
    data = null;
    job = null;
    resetReport();
  }
  if (!r.ok) throw Error(payload.error || "请登录后重试");
  return payload;
}
function show(next) {
  page = next;
  for (const b of document.querySelectorAll("nav button")) {
    const active = b.dataset.tab === page;
    b.classList.toggle("active", active);
    if (active) $("title").textContent = b.textContent;
    $(b.dataset.tab).hidden = !active && !(page === "home" && b.dataset.tab === "tasks");
  }
  $("detail").hidden = page !== "tasks" || !job;
  if (data) render();
}
function render() {
  const d = data,
    s = d.settings;
  document.body.classList.toggle("viewer", d.role === "viewer");
  $("role").textContent = d.role === "admin" ? "部署管理员" : "只读查看员";
  const rows = [
    ["生产服务", d.stats.maintenance ? "维护中" : d.stats.active ? "正常运行" : "服务异常"],
    ["当前提交", short(d.live)],
    ["远端 main", short(s.head)],
  ];
  $("cards").replaceChildren(
    ...rows.map(([k, v]) => {
      const x = node("div", "", "card");
      x.append(node("small", k), node("strong", v));
      return x;
    }),
  );
  const stale = d.now - s.received > 240;
  const tip =
    (!d.stats.worker && "发布进程已停止，请检查服务器服务") ||
    (d.stats.recovery && !d.jobs.some((j) => j.state === "running") && "发布事务尚未完成，正在等待恢复") ||
    s.problem ||
    (stale
      ? "同步节点离线，正在等待 GitHub 更新"
      : d.jobs[0]?.state === "review_required"
        ? "该版本尚未切换，请查看任务详情中的兼容结论和审阅记录。"
        : d.jobs[0]?.state === "failed"
          ? "最近一次任务失败，请查看日志。"
          : "");
  notice(tip);
  $("auto").replaceChildren(
    node("span", s.automatic ? "自动发布已开启" : "自动发布已暂停", "badge " + (s.automatic ? "good" : "")),
  );
  const rev = d.revisions.find((x) => x.sha === s.head);
  $("subject").textContent = [rev?.subject, rev?.author, rev?.ahead ? rev.ahead + " 个新提交" : ""]
    .filter(Boolean)
    .join(" · ");
  $("heartbeat").textContent =
    (s.enforce_review ? "待审时暂停切换 · " : "待审仅报告 · ") +
    "最近同步 " +
    fmt(s.received) +
    " · 间隔 60 秒 · " +
    (stale || s.problem ? "等待确认远端版本" : s.head === d.live ? "已是最新版本" : "存在待发布版本");
  $("stats").replaceChildren(
    ...[
      ["同步节点", stale ? "离线" : "在线"],
      ["发布进程", d.stats.worker ? "运行中" : "已停止"],
      ["系统负载", d.stats.load],
      ["内存使用", d.stats.memory + "%"],
      ["可用磁盘", d.stats.free + " GiB"],
    ].map(([k, v]) => {
      const x = node("span", k);
      x.append(node("strong", v));
      return x;
    }),
  );
  const working = !d.stats.worker || d.stats.recovery || d.jobs.some((j) => ["queued", "running"].includes(j.state));
  $("deploy").disabled = busy || working || stale || !!s.problem || s.head === d.live;
  $("test").disabled = busy || working || stale || !!s.problem;
  $("restart").disabled = busy || working;
  table(
    $("jobs"),
    ["任务", "版本", "触发", "状态", "前端跟进", "创建时间", "耗时", "详情"],
    d.jobs.slice(0, page === "home" ? 5 : 100).map((j) => [
      "#" + j.id + " " + actions[j.action],
      node("code", short(j.sha)),
      j.actor,
      node(
        "span",
        states[j.state],
        "badge " +
          (j.state === "failed" || j.state === "review_required" ? "warn" : j.state === "success" ? "good" : ""),
      ),
      node(
        "span",
        followLabels[j.followup] || "—",
        ["blocked", "changes_required", "pending"].includes(j.followup) ? "badge warn" : "",
      ),
      fmt(j.created),
      j.started ? Math.round((j.finished || d.now) - j.started) + " 秒" : "—",
      btn("详情与日志", () => {
        resetReport();
        job = j.id;
        pause = false;
        $("pause").textContent = "暂停滚动";
        show("tasks");
        logs().catch(() => notice("日志暂时无法读取"));
        $("detail").scrollIntoView();
      }),
    ]),
  );
  table(
    $("versions"),
    ["提交", "说明", "测试", "上线时间", "操作"],
    d.revisions.map((r) => [
      node("code", short(r.sha)),
      r.subject,
      r.tests || "—",
      fmt(r.deployed),
      r.sha === d.live
        ? "当前版本"
        : r.deployed && r.tests
          ? btn("回滚", () => submit("rollback", r.sha), true)
          : r.deployed
            ? "已归档"
            : r.verified
              ? "已验证"
              : "未发布",
    ]),
  );
  table(
    $("events"),
    ["时间", "操作者", "事件"],
    d.audit.map((a) => [fmt(a.at), a.actor, a.event]),
  );
  for (const el of $("settings").elements) el.disabled = d.role !== "admin";
  if (page !== "setup" || !$("jobsCount").value) {
    $("automatic").checked = s.automatic;
    $("jobsCount").value = s.jobs;
    $("delay").value = s.delay;
    $("retain").value = s.retain;
  }
}
let displayed,
  pageNo = 0,
  sequence = 0;
const conclusions = {
  compatible: "样例兼容",
  compatible_with_new_optional_capability: "新增可选能力",
  review_required: "待审阅",
  blocked: "不兼容，禁止发布",
  not_assessed: "未评估",
};
function resetReport() {
  sequence++;
  displayed = null;
  $("releaseRecord").textContent = "暂无发布记录";
  $("report").hidden = true;
  $("review").reset();
  $("searchPaths").value = "";
  $("exportRecord").disabled = true;
  $("log").textContent = "";
  pageNo = 0;
}
function renderPaths() {
  const filter = $("searchPaths").value.toLowerCase();
  const items = (displayed?.record.changed_paths || []).filter((row) =>
    [row.path, row.previous_path].some((p) => p?.toLowerCase().includes(filter)),
  );
  const pages = Math.max(1, Math.ceil(items.length / 25));
  pageNo = Math.min(Math.max(0, pageNo), pages - 1);
  $("previousPage").disabled = !pageNo;
  $("nextPage").disabled = pageNo >= pages - 1;
  $("pageNo").textContent = pageNo + 1 + " / " + pages + " · " + items.length + " 项";
  table(
    $("paths"),
    ["状态", "路径", "文件"],
    items
      .slice(pageNo * 25, pageNo * 25 + 25)
      .map((row) => [
        { added: "新增", modified: "修改", removed: "删除", renamed: "重命名" }[row.status] || row.status,
        (row.previous_path ? row.previous_path + " → " : "") + row.path,
        (row.binary ? "二进制 · " : "") + (row.bytes == null ? "—" : row.bytes + " B"),
      ]),
  );
}
$("searchPaths").oninput = () => {
  pageNo = 0;
  renderPaths();
};
$("previousPage").onclick = () => {
  pageNo--;
  renderPaths();
};
$("nextPage").onclick = () => {
  pageNo++;
  renderPaths();
};
function renderReport(release) {
  if (!release.available) {
    if (displayed) resetReport();
    $("releaseRecord").textContent = "暂无发布记录，历史任务可查看执行日志。";
    return;
  }
  const r = release.record,
    c = r.compatibility,
    v = r.validation,
    d = r.deployment;
  if (d.job_id !== job) return;
  if (
    displayed?.digest === release.digest &&
    displayed?.reviews[0]?.id === release.reviews[0]?.id &&
    displayed?.followup === release.followup &&
    displayed?.coverage_events?.[0]?.id === release.coverage_events?.[0]?.id &&
    $("releaseRecord").textContent !== "发布记录暂时无法读取"
  )
    return;
  displayed = release;
  $("report").hidden = false;
  $("exportRecord").disabled = false;
  $("releaseRecord").textContent = [
    short(r.previous_backend_revision || "未知"),
    "→",
    short(r.backend_revision),
    "·",
    conclusions[c.state] || "未评估",
    "·",
    r.frontend_impact.areas.join("、") || "未定位到具体页面",
  ].join(" ");
  const features = Object.entries(v.web_checks?.features || {});
  const workloads = Object.entries(v.web_checks?.workloads || {});
  $("reason").textContent = r.frontend_impact.reason + " · 仅覆盖已检查的样例和声明，未执行页面测试。";
  table(
    $("checks"),
    ["检查项", "结果", "依据"],
    [
      ["CTest", v.ctest.passed == null ? "未核实" : v.ctest.passed + " 项通过", r.artifacts.ctest_report_sha256 || "—"],
      [
        "仿真验证",
        v.simulation_smoke.state === "passed" ? "两项通过" : "未完成",
        v.simulation_smoke.cases.join("、") || "—",
      ],
      [
        "Web 与 Bridge",
        short(c.frontend_release_identity?.release_identity || "未知"),
        c.bridge_schema_set_revision || "—",
      ],
      [
        "前端依赖",
        features.length ? features.filter(([, ok]) => ok === true).length + "/" + features.length + " 可用" : "未检查",
        features.map(([name, ok]) => name + (ok ? " ✓" : " ✗")).join("、") || "—",
      ],
      [
        "注册工作负载",
        workloads.length
          ? workloads.filter(([, state]) => state === "passed").length + "/" + workloads.length + " 通过"
          : "未检查",
        workloads
          .map(
            ([name, state]) =>
              name +
              " · " +
              ({ passed: "通过", missing_or_invalid: "缺失或无效", disabled: "入口关闭", failed: "执行或校验失败" }[
                state
              ] || state),
          )
          .join("、") || "—",
      ],
      ["能力版本", short(c.capability_revision || "未知"), d.phase || "—"],
      ["任务结束时在服版本", short(d.live || "未知"), d.note],
    ],
  );
  const diffs = [...r.contract_changes, ...r.capability_changes];
  $("diffTitle").textContent =
    "能力与接口差异 · " +
    (c.runtime_capability_comparison === "baseline_unavailable" ? "缺在服样例" : diffs.length + " 项");
  table(
    $("differences"),
    ["字段", "原值", "候选值"],
    diffs.map((x) => [x.path, JSON.stringify(x.before) ?? "—", JSON.stringify(x.after) ?? "—"]),
  );
  $("commitTitle").textContent = "提交范围 · " + (r.commit_range.complete ? r.commits.length + " 条" : "记录不完整");
  table(
    $("commits"),
    ["提交", "作者", "说明"],
    r.commits.map((x) => [short(x.sha), x.author, x.subject]),
  );
  $("pathTitle").textContent =
    "文件差异 · " +
    (r.changed_paths == null ? "未知" : r.changed_paths.length + " 项") +
    (r.paths_verified ? "" : " · 未复核");
  renderPaths();
  table(
    $("reviews"),
    ["时间", "审阅人", "结论", "功能区与任务", "依据"],
    release.reviews.map((x) => [
      fmt(x.at),
      x.actor,
      x.decision === "accepted" ? "已确认" : "需要改造",
      x.area + " · " + x.task,
      x.reason,
    ]),
  );
  $("reviewTitle").textContent = "前端跟进与审阅 · " + (followLabels[release.followup] || "暂无待办");
  table(
    $("coverage"),
    ["前端上线时间", "构建", "声明覆盖任务", "测试依据"],
    (release.coverage_events || []).map((x) => [
      fmt(x.at),
      short(x.web),
      x.coverage.backend_revision === r.backend_revision ? (x.coverage.tasks || []).join("、") : "未声明",
      x.coverage.backend_revision === r.backend_revision ? (x.coverage.tests || []).join("、") : "—",
    ]),
  );
  $("review").hidden =
    data.role !== "admin" ||
    !c.binding ||
    !["verified", "review_required", "deployed", "rolled_back", "restarted"].includes(d.state);
  $("accept").disabled = c.state === "blocked";
}
$("review").onsubmit = async (e) => {
  e.preventDefault();
  if (!displayed || busy || !e.submitter) return;
  const id = job;
  busy = true;
  try {
    await request("/action", {
      action: "review",
      job_id: id,
      digest: displayed.digest,
      decision: e.submitter.value,
      ...Object.fromEntries(new FormData(e.target)),
    });
    if (job === id) e.target.reset();
    await refresh();
  } catch (error) {
    alert(error.message);
  } finally {
    busy = false;
    if (data) render();
  }
};
$("exportRecord").onclick = () => {
  if (!displayed) return;
  const a = node("a", "");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(displayed, null, 2)], { type: "application/json" }));
  a.download = "backend-release-" + job + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
async function logs() {
  if (!job || page !== "tasks") return;
  const id = job,
    token = ++sequence;
  const selected = data.jobs.find((item) => item.id === id);
  const [res, release] = await Promise.all([request("/log/" + id), request("/release-record/" + id).catch(() => null)]);
  if (job !== id || token !== sequence || !data) return;
  $("jobtitle").textContent = "任务 #" + id + " · " + (selected?.note || "执行日志");
  if (release) renderReport(release);
  else {
    $("releaseRecord").textContent = "发布记录暂时无法读取";
  }
  $("log").textContent = res.text;
  if (!pause) $("log").scrollTop = $("log").scrollHeight;
}
async function refresh(afterLogin = false) {
  try {
    data = await request("/status");
    $("gate").hidden = true;
    $("shell").hidden = false;
    render();
    await logs();
  } catch {
    if (data) notice("管理服务连接失败，正在重试");
    else if (afterLogin === true) $("error").textContent = "未能恢复管理会话，请检查浏览器是否允许本站 Cookie。";
  }
}
async function submit(action, sha, extra = {}) {
  if (busy) return;
  if (
    ["publish", "rollback", "restart"].includes(action) &&
    !confirm("确认" + actions[action] + "生产服务 " + short(sha || data.live) + "？")
  )
    return;
  busy = true;
  try {
    await request("/action", { action, sha, ...extra });
    show(action === "settings" ? "home" : "tasks");
    await refresh();
  } catch (e) {
    alert(e.message);
  } finally {
    busy = false;
    if (data) render();
  }
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await request("/login", Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    $("error").textContent = "";
    await refresh(true);
  } catch (e) {
    $("error").textContent = e.message;
  }
};
$("logout").onclick = async () => {
  await request("/logout", {});
  location.reload();
};
$("refresh").onclick = refresh;
$("deploy").onclick = () => submit("publish", data.settings.head);
$("restart").onclick = () => submit("restart", data.live);
$("test").onclick = () => submit("check", data.settings.head);
$("pause").onclick = () => {
  pause = !pause;
  $("pause").textContent = pause ? "恢复滚动" : "暂停滚动";
};
$("download").onclick = () => {
  const a = node("a", "");
  a.href = URL.createObjectURL(new Blob([$("log").textContent]));
  a.download = "deploy-" + job + ".log";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$("settings").onsubmit = (e) => {
  e.preventDefault();
  submit("settings", null, {
    automatic: $("automatic").checked,
    jobs: +$("jobsCount").value,
    delay: +$("delay").value,
    retain: +$("retain").value,
  });
};
for (const b of document.querySelectorAll("nav button")) b.onclick = () => show(b.dataset.tab);
show(page);
refresh();
setInterval(() => {
  if (data && !document.hidden) refresh();
}, 3500);
