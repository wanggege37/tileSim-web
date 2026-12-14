#!/usr/bin/env node
import {login, messageFor, siteOrigin} from "./login.mjs";
import {createHash} from "node:crypto";
import {readFileSync, readdirSync, writeFileSync} from "node:fs";
import {parseArgs} from "node:util";
import {Readable} from "node:stream";
import {finished} from "node:stream/promises";
import {parse, stringify} from "lossless-json";
import Ajv2020 from "ajv/dist/2020.js";

const catalog = JSON.parse(readFileSync(new URL("./commands.generated.json", import.meta.url), "utf8"));
const options = Object.fromEntries([
  "base-url", "run-id", "scenario-id", "package-id", "artifact-id", "input",
  "idempotency-key", "last-event-id", "timeout", "output", "operation",
].map(key => [key, {type: "string"}]));
options.help = {type: "boolean"};
options.agent = {type: "boolean"};
options["http-trial"] = {type: "boolean"};
const terminal = new Set(["completed", "failed", "cancelled", "canceled", "incomplete"]);
const emit = value => process.stdout.write(stringify(value) + "\n");
const flag = name => name.toLowerCase().replaceAll("_", "-");

async function main(args = process.argv.slice(2), session = null) {
  const {values, positionals} = parseArgs({args, options, allowPositionals: true});
  const command = positionals.join(".");
  if (values.help && command === "auth.login") {
    process.stdout.write("auth login --base-url ORIGIN [--agent] [--http-trial]\n" +
      "--agent prints a browser approval link and reads commands on stdin after approval.\n" +
      "--http-trial allows unencrypted pairing only at a private IPv4 address with a port.\n");
    return;
  }
  if (values.help || command === "help" || !command) {
    const selected = Object.hasOwn(catalog.commands, command) ? catalog.commands[command] : undefined;
    process.stdout.write(selected ? stringify(selected, null, 2) + "\n"
      : "Usage: tilesim [--base-url URL] <group> <command> [options]\n" +
        Object.entries(catalog.commands).map(([id, item]) =>
          "  " + id.replace(".", " ") + " [" + item.effect + "] " + item.summary).join("\n") +
        "\nRun a command with --help to see its operation parameters.\n");
    return;
  }
  if (command === "commands") return emit(catalog);
  const entry = Object.hasOwn(catalog.commands, command) ? catalog.commands[command] : undefined;
  if (!entry) throw new Error("Unknown command " + command);
  if (session && (values["base-url"] !== undefined || values.input === "-" || command === "auth.login"))
    throw new Error("The paired site is fixed. Use an input file. Start a new process to change sites.");
  const baseValue = session?.origin ?? values["base-url"] ?? process.env.TILESIM_BASE_URL;
  if (!baseValue) throw new Error("Set --base-url or TILESIM_BASE_URL");
  if (command !== "auth.login" && (values.agent || values["http-trial"]))
    throw new Error("--agent and --http-trial are only available with auth login.");
  if (values["http-trial"] && !values["base-url"]) throw new Error("--http-trial requires an explicit --base-url.");
  const httpTrial = session?.httpTrial ?? values["http-trial"] ?? false;
  const origin = siteOrigin(baseValue, httpTrial);
  if (command === "auth.login") {
    if (Object.keys(values).some(key => !["base-url", "agent", "http-trial"].includes(key)))
      throw new Error("Use --base-url, --agent or --http-trial with auth login.");
    return login(origin, catalog, main, {httpTrial, agent: values.agent});
  }
  const prefix = origin + catalog.apiPath;
  const timeout = Number(values.timeout ?? 30);
  const timeoutMs = Math.ceil(timeout * 1000);
  if (!(timeout > 0 && timeout <= 3600)) throw new Error("--timeout must be in (0, 3600] seconds");
  const body = values.input ? readFileSync(values.input === "-" ? 0 : values.input, "utf8") : undefined;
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
    const headers = new Headers(session?.headers);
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
      signal: session ? AbortSignal.any([signal, session.signal]) : signal,
      ...(op.bodyRequired ? {body} : {}),
    });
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

  async function verifiedArtifact(runId, artifactId) {
    if (!runId || !artifactId) throw new Error("Specify --run-id and --artifact-id");
    const manifest = await request(getOp("getArtifactManifest"), {params: {run_id: runId}});
    if (manifest.run_id !== runId || manifest.api_version !== catalog.apiVersion ||
        manifest.schema_set_revision !== catalog.schemaRevision ||
        manifest.schema_version !== "tilesim.bridge.artifact_manifest.v2")
      throw new Error("Artifact manifest identity mismatch");
    const matches = manifest.artifacts.filter(item => item.artifact_id === artifactId);
    if (matches.length !== 1) throw new Error("Artifact unavailable in verified manifest");
    const record = matches[0];
    if (!["ready", "expected_absence"].includes(record.content_status ?? "ready"))
      throw new Error("Unsupported artifact content status");
    const response = await request(getOp("getArtifact"), {params: {run_id: runId, artifact_id: artifactId}, raw: true});
    const bytes = Buffer.from(await response.arrayBuffer());
    if (String(bytes.length) !== String(record.bytes) || createHash("sha256").update(bytes).digest("hex") !== record.sha256)
      throw new Error("Artifact length or SHA-256 mismatch");
    const value = parse(bytes.toString("utf8"));
    const identity = typeof value.contract_version === "string" ? value.contract_version : value.schema_version;
    if (record.schema_identity && identity !== record.schema_identity) throw new Error("Artifact schema identity mismatch");
    if (value.run_id !== undefined && value.run_id !== runId) throw new Error("Artifact run ID mismatch");
    return {record, value, bytes};
  }

  if (command === "run.wait") {
    const runId = values["run-id"];
    if (!runId) throw new Error("Missing --run-id");
    const deadline = Date.now() + timeoutMs;
    let last = values["last-event-id"];
    let state;
    while (Date.now() < deadline) {
      session?.signal.throwIfAborted();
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
    if (values.output) {
      writeFileSync(values.output, artifact.bytes, {flag: "wx"});
      return emit({run_id: values["run-id"], artifact: artifact.record, output: values.output});
    }
    return emit(artifact.value);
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
    if (!output.api_compatible || !output.health.execution_ready) process.exitCode = 2;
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
