#!/usr/bin/env node
import {submit} from "./device.mjs";
import {localHistory} from "./local-history.mjs";
import {loadSite, checkSite, siteOrigin, messageFor} from "./site.mjs";
import {compareRuns, recentRuns, runSummary} from "./run-summary.mjs";
import {artifactSlice} from "./json-pointer.mjs";
import {createHash} from "node:crypto";
import {existsSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {parseArgs} from "node:util";
import {Readable} from "node:stream";
import {finished} from "node:stream/promises";
import {parse, stringify} from "lossless-json";
import Ajv2020 from "ajv/dist/2020.js";

const catalog = JSON.parse(readFileSync(new URL("./commands.generated.json", import.meta.url), "utf8"));
const options = Object.fromEntries([
  "base-url", "run-id", "scenario-id", "package-id", "artifact-id", "input",
  "idempotency-key", "last-event-id", "timeout", "output", "operation",
  "against", "status", "limit", "pointer",
].map(key => [key, {type: "string"}]));
options["with-source"] = {type: "boolean"};
options.help = {type: "boolean"};
options["validate-only"] = {type: "boolean"};
options["http-trial"] = {type: "boolean"};
const terminal = new Set(["completed", "failed", "cancelled", "canceled", "incomplete"]);
const emit = value => process.stdout.write(stringify(value) + "\n");
const flag = name => name.toLowerCase().replaceAll("_", "-");

async function main(args = process.argv.slice(2)) {
  const {values, positionals} = parseArgs({args, options, allowPositionals: true});
  const command = positionals.join(".");
  if (values.help || command === "help" || !command) {
    const selected = Object.hasOwn(catalog.commands, command) ? catalog.commands[command] : undefined;
    process.stdout.write(selected ? stringify(selected, null, 2) + "\n"
      : "Usage: tilesim [--base-url URL] <group> <command> [options]\n" +
        "  run simulate                 Run DES and save results on this computer and linked workspace.\n" +
        "  run import --run-id ID       Import a local run into the linked workspace.\n" +
        Object.entries(catalog.commands).map(([id, item]) =>
          "  " + id.replace(".", " ") + " [" + item.effect + "] " + item.summary).join("\n") +
        "\nRun a command with --help to see its operation parameters.\n");
    return;
  }
  if (command === "commands") return emit(catalog);
  if (command === "run.import") {
    const site = loadSite();
    if (!site?.device_id || !values["run-id"] || Object.keys(values).length !== 1)
      throw new Error("请使用已绑定的 Skill，指定 run import --run-id <本机运行 ID>。");
    const saved = localHistory(site.origin).load(values["run-id"]);
    if (!saved.ephemeral) throw new Error("该次实验已同步。");
    return emit(await submit(site, "import", stringify(saved)));
  }
  const entry = Object.hasOwn(catalog.commands, command) ? catalog.commands[command] : undefined;
  if (!entry) throw new Error("Unknown command " + command);
  if ((values.pointer !== undefined || values["with-source"]) && command !== "artifact.get")
    throw new Error("--pointer and --with-source require artifact get");
  if (values.against !== undefined && command !== "run.compare") throw new Error("--against requires run compare");
  if ((values.status !== undefined || values.limit !== undefined) && command !== "run.list")
    throw new Error("--status and --limit require run list");
  const profile = loadSite();
  const configured = values["base-url"] && values["base-url"] !== profile?.origin ? null : profile;
  const baseValue = values["base-url"] ?? configured?.origin ?? process.env.TILESIM_BASE_URL;
  if (!baseValue && command === "site.check") {
    process.exitCode = 2;
    return emit({state:"site_required", cli:"ready", summary:"尚未选择站点，请从目标站点下载 Skill 包。"});
  }
  if (!baseValue) throw new Error("Set --base-url or TILESIM_BASE_URL");
  if (command === "site.check") {
    if (Object.keys(values).some(k => !["base-url","http-trial"].includes(k)))
      throw new Error("Use site check without task flags.");
    const result = await checkSite(siteOrigin(baseValue, configured?.httpTrial || values["http-trial"]), catalog);
    if (result.state !== "ready") process.exitCode = 2;
    return emit({...result, edition: configured?.edition, http_trial: configured?.httpTrial || !!values["http-trial"]});
  }
  const direct = command === "run.simulate" || command === "run.template";
  if (values["validate-only"] && command !== "run.simulate") throw new Error("--validate-only requires run simulate");
  if (direct) {
    if (profile?.device_id && !configured)
      throw new Error("已绑定的安装仅能向原站点提交，请从目标站点重新下载安装。");
    const allowed = ["base-url", "http-trial", ...(command === "run.template" ? ["scenario-id"] : ["input", "output", "validate-only"])];
    if (Object.keys(values).some(k => !allowed.includes(k)))
      throw new Error("Check options with run simulate --help.");
    if (values.output && (values["validate-only"] || existsSync(values.output)))
      throw new Error("Choose a new replay file for execution only.");
    if (configured?.edition === "desktop") throw new Error("Desktop runs use run create without pairing.");
  }
  const httpTrial = values["http-trial"] ?? configured?.httpTrial;
  const origin = siteOrigin(baseValue, httpTrial);
  const personal = configured?.edition === "personal" || httpTrial || origin.startsWith("https://");
  const history = localHistory(origin);
  const local = personal || values["run-id"]?.startsWith("run-direct-");
  const prefix = origin + catalog.apiPath;
  const timeout = Number(values.timeout ?? (direct ? 85 : 30));
  const timeoutMs = Math.ceil(timeout * 1000);
  if (!(timeout > 0 && timeout <= 3600)) throw new Error("--timeout must be in (0, 3600] seconds");
  const body = (values.input !== undefined
    ? readFileSync(values.input === "-" ? 0 : values.input, "utf8").replace(/^\uFEFF/, "")
    : command === "run.simulate" ? '{"scenario_id":"s1_des_example","fidelity_policy":"des"}' : undefined);
  if (body !== undefined) parse(body);
  const suppliedKey = values["idempotency-key"];
  if (suppliedKey !== undefined && !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey))
    throw new Error("Invalid --idempotency-key");
  const getOp = id => {
    const op = entry.operations.find(candidate => candidate.id === id);
    if (!op) throw new Error("Operation is outside the command contract");
    return op;
  };

  async function request(op, {params = {}, signal = AbortSignal.timeout(timeoutMs), raw = false} = {}) {
    const headers = new Headers();
    let path = op.path;
    for (const parameter of op.parameters) {
      const value = params[parameter.name] ?? values[flag(parameter.name)];
      if (!value && parameter.required) throw new Error("Missing --" + flag(parameter.name));
      if (!value) continue;
      if (parameter.in === "header") headers.set(parameter.name, value);
      if (parameter.in === "path") {
        if (value === "." || value === "..") throw new Error("Invalid path parameter");
        path = path.replace("{" + parameter.name + "}", encodeURIComponent(value));
      }
    }
    if (op.bodyRequired && body === undefined) throw new Error("Missing --input JSON file");
    if (op.bodyRequired) headers.set("Content-Type", "application/json");
    const response = await fetch(prefix + path, {
      method: op.method, headers, redirect: "error",
      signal,
      ...(op.bodyRequired ? {body} : {}),
    });
    if (direct && [401, 403, 404].includes(response.status))
      throw new Error("本站暂不支持直接仿真，请核对站点与 Skill 版本。");
    if (!response.ok) {
      const message = await response.text();
      let detail;
      try { detail = parse(message); } catch { detail = {message}; }
      throw Object.assign(new Error("HTTP " + response.status), {detail, httpStatus: response.status});
    }
    if (raw) return response;
    const payload = await response.text();
    return parse(payload);
  }

  async function getManifest(runId) {
    const manifest = await request(getOp("getArtifactManifest"), {params: {run_id: runId}});
    return checkManifest(runId, manifest);
  }

  function checkManifest(runId, manifest) {
    if (manifest.run_id !== runId || manifest.api_version !== catalog.apiVersion ||
        manifest.schema_set_revision !== catalog.schemaRevision ||
        manifest.schema_version !== "tilesim.bridge.artifact_manifest.v2")
      throw new Error("Artifact manifest identity mismatch");
    return manifest;
  }

  async function verifiedArtifact(runId, artifactId) {
    if (!runId || !artifactId) throw new Error("Specify --run-id and --artifact-id");
    const manifest = await getManifest(runId);
    const matches = manifest.artifacts.filter(item => item.artifact_id === artifactId);
    if (matches.length !== 1) throw new Error("Artifact unavailable in verified manifest");
    return readArtifact(runId, matches[0]);
  }

  async function readArtifact(runId, record) {
    const response = await request(getOp("getArtifact"), {params: {run_id: runId, artifact_id: record.artifact_id}, raw: true});
    return verifyBytes(runId, record, Buffer.from(await response.arrayBuffer()));
  }

  function verifyBytes(runId, record, bytes) {
    const artifactId = record.artifact_id;
    if (!["ready", "expected_absence"].includes(record.content_status ?? "ready"))
      throw new Error("Unsupported artifact content status");
    if (String(bytes.length) !== String(record.bytes) || createHash("sha256").update(bytes).digest("hex") !== record.sha256)
      throw new Error("Artifact length or SHA-256 mismatch");
    const value = parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
    const identity = typeof value.contract_version === "string" ? value.contract_version : value.schema_version;
    if (record.schema_identity && identity !== record.schema_identity) throw new Error("Artifact schema identity mismatch");
    if (value.run_id !== undefined && value.run_id !== runId) throw new Error("Artifact run ID mismatch");
    if (artifactId === "run-result" && value.summary?.run_id !== runId) throw new Error("Report run ID mismatch");
    return {record, value, bytes};
  }

  if (direct) {
    const readiness = await checkSite(origin, catalog);
    if (readiness.state !== "ready") {
      process.exitCode = 2;
      return emit(readiness);
    }
    if (command === "run.template") {
      return emit(await request(getOp("directTemplate"), {params: {"X-TileSim-Scenario": values["scenario-id"]}}));
    }
    const mode = values["validate-only"] ? "validate" : "replay";
    if (configured?.registration) throw new Error("请先运行安装器绑定设备。");
    const sync = mode !== "validate" && !!configured?.device_id;
    const result = sync ? await submit(configured, "simulate", body)
      : await request(getOp("directSimulation"), {params: {"X-TileSim-Mode": mode}});
    if (mode === "validate") {
      if (result.valid !== true || result.submitted !== false) throw new Error("Invalid validation response");
      return emit(result);
    }
    const id = result.run?.run_id;
    if (result.ephemeral !== !sync || !id || !terminal.has(result.run.status) ||
        result.run.scenario_id !== parse(body).scenario_id) throw new Error("Invalid direct simulation response");
    const read = entry => verifyBytes(id, entry, Buffer.from(result.artifacts[entry.artifact_id], "base64"));
    const summary = await runSummary(id, {
      getRun: () => result.run,
      getManifest: () => checkManifest(id, result.manifest),
      readArtifact: (_, record) => read(record).value,
    });
    const output = {...summary, site: origin, ephemeral: !sync, synced: sync};
    if (summary.status !== "completed") process.exitCode = 3;
    else if (values.output || result.manifest.artifacts.some(item => item.artifact_id === "execution-replay")) {
      const records = result.manifest.artifacts.filter(entry => entry.artifact_id === "execution-replay");
      if (records.length !== 1 || records[0].content_status !== "ready" ||
          records[0].contract_status !== "supported" || records[0].schema_identity !== "tilesim.execution_replay.v1")
        throw new Error("Verified replay unavailable");
      const replay = read(records[0]);
      if (replay.value.run_id !== id) throw new Error("Replay run ID mismatch");
      if (values.output) writeFileSync(values.output, replay.bytes, {flag:"wx"});
      output.replay = {output: values.output, bytes: replay.bytes.length, sha256: replay.record.sha256};
    }
    try {
      output.local_history = history.save(result);
    } catch {
      output.warning = "未能保存本机历史。请保留本次结果，避免重复运行。";
    }
    return emit(output);
  }

  if (local) {
    const id = values["run-id"];
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (command === "run.list")
      return emit({site:origin, source:"local", runs:recentRuns(history.list(),values.status,limit)});
    const saved = runId => {
      const result = history.load(runId);
      const manifest = result.manifest;
      // Saved evidence is bound to its original schema revision. The artifact
      // reader still checks the identity, hash and run binding of each file.
      if (manifest && (manifest.run_id !== runId || manifest.api_version !== catalog.apiVersion ||
          manifest.schema_version !== "tilesim.bridge.artifact_manifest.v2"))
        throw new Error("Local manifest identity mismatch");
      const read = record => verifyBytes(runId, record, Buffer.from(result.artifacts[record.artifact_id], "base64"));
      return {result, manifest, read};
    };
    const summarize = runId => {
      const {result, manifest, read} = saved(runId);
      return runSummary(runId, {
        getRun: () => result.run, getManifest: () => manifest, readArtifact: (_, record) => read(record).value,
      });
    };
    if (command === "run.summary") return emit(await summarize(id));
    if (command === "run.compare") return emit(await compareRuns(id, values.against, summarize));
    if (command === "run.get" || command === "run.wait") return emit(history.load(id).run);
    if (command === "artifact.list") return emit(saved(id).manifest ?? {run_id:id, artifacts:[]});
    if (command === "artifact.get" || command === "replay.read") {
      const {manifest, read} = saved(id);
      const key = command === "replay.read" ? "execution-replay" : values["artifact-id"];
      const matches = manifest?.artifacts.filter(entry => entry.artifact_id === key);
      if (matches?.length !== 1) throw new Error("Local artifact unavailable");
      return showArtifact(read(matches[0]));
    }
    throw new Error("本站 Skill 请用 run simulate 执行、run list 查询本机结果。网页工作区功能请在网页使用。");
  }

  if (command === "run.list") {
    const result = await request(getOp("listRuns"));
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    return emit({...result, runs: recentRuns(result.runs, values.status, limit)});
  }

  if (command === "run.summary" || command === "run.compare") {
    const summarize = runId => runSummary(runId, {
      getRun: id => request(getOp("getRun"), {params: {run_id: id}}),
      getManifest,
      readArtifact: async (id, entry) => (await readArtifact(id, entry)).value,
    });
    const id = values["run-id"];
    if (!id) throw new Error("Missing --run-id");
    if (command === "run.summary") return emit(await summarize(id));
    if (!values.against) throw new Error("Missing --against");
    return emit(await compareRuns(id, values.against, summarize));
  }

  if (command === "run.wait") {
    const runId = values["run-id"];
    if (!runId) throw new Error("Missing --run-id");
    const deadline = Date.now() + timeoutMs;
    let last = values["last-event-id"];
    let state;
    while (Date.now() < deadline) {
      const slice = AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now())));
      try {
        const response = await request(getOp("getRunEvents"), {params: {"Last-Event-ID": last}, signal: slice, raw: true});
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream()).pipeThrough(eventStream())) {
          last = chunk.id ?? last;
          if (terminal.has(chunk.data?.status)) break;
        }
      } catch (error) { if ([401, 403, 404].includes(error.httpStatus)) throw error; }
      if (Date.now() >= deadline) break;
      state = await request(getOp("getRun"), {signal: AbortSignal.timeout(Math.max(1, deadline - Date.now()))})
        .catch(error => {
          if (error.name !== "TimeoutError" && !(error instanceof TypeError) &&
              ![429, 502, 503, 504].includes(error.httpStatus)) throw error;
        });
      if (terminal.has(state?.status)) {
        emit(state);
        if (state.status !== "completed") process.exitCode = 3;
        return;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
    }
    emit({run_id: runId, status: state?.status ?? "unknown", wait_timed_out: true, last_event_id: last});
    process.exitCode = 4;
    return;
  }

  if (command === "artifact.get" || command === "replay.read") {
    const artifact = await verifiedArtifact(values["run-id"], command === "replay.read" ? "execution-replay" : values["artifact-id"]);
    return showArtifact(artifact);
  }

  function showArtifact(artifact) {
    if (values.output) {
      writeFileSync(values.output, artifact.bytes, {flag: "wx"});
      return emit({run_id: values["run-id"], artifact: artifact.record, output: values.output});
    }
    const slice = artifactSlice(values["run-id"], artifact.record, artifact.value, values.pointer);
    return emit(values["with-source"] ? slice : slice.value);
  }

  if (command === "experiment.validate") {
    if (body === undefined) throw new Error("Missing --input JSON file");
    const schemas = new URL("../../bridge/contracts/schemas/", import.meta.url);
    const ajv = new Ajv2020({strict: false, validateFormats: false, allErrors: true});
    for (const name of readdirSync(schemas).filter(name => name.endsWith(".schema.json"))) {
      const schema = JSON.parse(readFileSync(new URL(name, schemas), "utf8"));
      if (schema.$id) ajv.addSchema(schema);
    }
    const validate = ajv.getSchema("https://tilesim.local/contracts/create-run-request.schema.json");
    if (!validate(JSON.parse(body))) {
      emit({valid: false, scope: "json_schema", errors: validate.errors});
      process.exitCode = 2;
      return;
    }
    const descriptor = await request(getOp("experimentSchema"));
    if (descriptor.schema_set_revision !== catalog.schemaRevision)
      throw new Error("Site schema revision differs from the CLI schema");
    const scenario = parse(body).scenario_id;
    if (!descriptor.scenarios.some(item => item.scenario_id === scenario && item.available)) {
      emit({valid: false, scope: "scenario_availability", errors: [{instancePath: "/scenario_id", message: "Scenario unavailable at this site"}]});
      process.exitCode = 2;
      return;
    }
    return emit({valid: true, scope: "json_schema", descriptor});
  }

  if (command === "experiment.design_space") {
    if (body === undefined || !parse(body).design_space_candidates)
      throw new Error("Provide a CreateRunRequest with design_space_candidates");
    return emit(await request(getOp("createRun")));
  }

  if (command === "run.events") {
    const response = await request(getOp("getRunEvents"), {raw: true});
    const stream = Readable.fromWeb(response.body);
    stream.pipe(process.stdout, {end: false});
    await finished(stream);
    return;
  }
  if (values.operation) return emit(await request(getOp(values.operation)));
  if (entry.operations.length === 1) {
    emit(await request(entry.operations[0]));
    return;
  }
  if (entry.effect !== "read") throw new Error("Choose an explicit --operation from --help");
  const results = await Promise.all(entry.operations.map(async op => [op.id, await request(op)]));
  const output = Object.fromEntries(results);
  if (command === "site.doctor") {
    output.api_compatible = output.manifest.api_version === catalog.apiVersion;
    output.schema_current = output.manifest.schema_set_revision === catalog.schemaRevision;
    if (!output.api_compatible || !output.schema_current || !output.health.execution_ready) process.exitCode = 2;
  }
  emit(output);
}

function eventStream() {
  let pending = "";
  return new TransformStream({
    transform(chunk, controller) {
      pending += chunk;
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        const lines = pending.slice(0, boundary.index).split(/\r?\n/);
        pending = pending.slice(boundary.index + boundary[0].length);
        const id = lines.find(line => line.startsWith("id:"))?.slice(3).trim();
        const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (data) controller.enqueue({id, data: parse(data)});
      }
    },
  });
}
main().catch(error => {
  process.stderr.write(stringify({error: messageFor(error), http_status: error.httpStatus, detail: error.detail}) + "\n");
  process.exitCode = 2;
});
