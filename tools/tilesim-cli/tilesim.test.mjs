import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { runSummary } from "./run-summary.mjs";

test("summary preserves legacy PD zeros, exact ps and compact expected absence", async () => {
  const run_id = "run-pd";
  const entry = { artifact_id: "metrics", schema_identity: "tilesim.metrics_report.v1", contract_status: "supported" };
  const summary = await runSummary(run_id, {
    getRun: async () => ({ run_id, status: "completed", report_mode: "request_metrics_only" }),
    getManifest: async () => ({ run_id, artifacts: [entry] }),
    readArtifact: async () => ({
      run_id,
      system_summary: {
        pd_disaggregation: {
          has_handoff_evidence: true,
          handoff_record_count: 0,
          handoff_ready_event_count: 2,
          decode_wait_for_handoff_ps: "9007199254740993",
        },
      },
    }),
  });
  assert.equal(summary.report.pd_disaggregation.handoff_record_count, 0);
  assert.equal(summary.report.pd_disaggregation.decode_wait_for_handoff_ps, "9007199254740993");
  assert.equal(summary.evidence["tail-cause-chain"].state, "expected_absence");
  assert.equal(summary.evidence["run-result"].state, "missing");
});

const cli = fileURLToPath(new URL("./tilesim.mjs", import.meta.url));
const catalog = JSON.parse(readFileSync(new URL("./commands.generated.json", import.meta.url)));
const execute = promisify(execFile);

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return ["--base-url", "http://127.0.0.1:" + server.address().port];
}

test("rejects artifact corruption and keeps large integer precision", async (t) => {
  const runId = "run-fixture";
  const body =
    '{"run_id":"run-fixture","contract_version":"contract.v1","schema_version":"schema.v1","a/b":[{"~ps":9007199254740993,"zero":0}]}';
  let corrupted = false;
  const base = await fixture(t, (req, res) => {
    if (req.url.endsWith("/artifacts")) {
      res.end(
        JSON.stringify({
          run_id: runId,
          api_version: catalog.apiVersion,
          schema_set_revision: catalog.schemaRevision,
          schema_version: "tilesim.bridge.artifact_manifest.v2",
          artifacts: [
            {
              artifact_id: "metrics",
              schema_identity: "contract.v1",
              bytes: Buffer.byteLength(body),
              sha256: createHash("sha256").update(body).digest("hex"),
            },
          ],
        }),
      );
    } else res.end(corrupted ? body.replace("9007199254740993", "9007199254740994") : body);
  });
  const args = [cli, ...base, "artifact", "get", "--run-id", runId, "--artifact-id", "metrics"];
  assert.match((await execute(process.execPath, args)).stdout, /9007199254740993/);
  const selected = [...args, "--pointer", "/a~1b/0/~0ps", "--with-source"];
  const { stdout } = await execute(process.execPath, selected);
  assert.match(stdout, /"value":9007199254740993/);
  assert.deepEqual(JSON.parse(stdout).source, {
    run_id: runId,
    artifact_id: "metrics",
    sha256: createHash("sha256").update(body).digest("hex"),
    pointer: "/a~1b/0/~0ps",
  });
  assert.equal((await execute(process.execPath, [...args, "--pointer", "/a~1b/0/zero"])).stdout.trim(), "0");
  for (const pointer of ["/a~1b/-1", "/a~1b/00", "/a~1b/length", "/a~1b/0/~0ps/value", "/~2"]) {
    await assert.rejects(execute(process.execPath, [...args, "--pointer", pointer]), /JSON Pointer/);
  }
  corrupted = true;
  await assert.rejects(execute(process.execPath, [...args, "--pointer", "/a~1b/0/zero"]), /SHA-256 mismatch/);
  await assert.rejects(
    execute(process.execPath, args),
    (error) => error.code === 2 && /SHA-256 mismatch/.test(error.stderr),
  );
});

test("wait resumes SSE and tolerates a transient polling failure", async (t) => {
  const resume = [];
  const base = await fixture(t, (req, res) => {
    if (req.url.endsWith("/events")) {
      resume.push(req.headers["last-event-id"]);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('id: 1\ndata: {"status":"running"}\n\n');
    } else if (resume.length === 1) {
      res.writeHead(503);
      res.end('{"error":"temporarily unavailable"}');
    } else res.end('{"run_id":"run-fixture","status":"incomplete"}');
  });
  await assert.rejects(
    execute(process.execPath, [cli, ...base, "run", "wait", "--run-id", "run-fixture", "--timeout", "5"]),
    (error) => error.code === 3 && JSON.parse(error.stdout).status === "incomplete",
  );
  assert.deepEqual(resume, [undefined, "1"]);
});

test("run summary and compare preserve evidence states, exact integers, ordering and run binding", async (t) => {
  let wrongRun = false;
  const base = await fixture(t, (req, res) => {
    const id = req.url.split("/")[3];
    const body =
      '{"schema_version":"tilesim.s1_runtime_event_summary.v1","run_id":"' +
      (wrongRun ? "run-other" : id) +
      '","complete_events":' +
      (id === "run-a" ? "0" : "9007199254740993") +
      "}";
    if (req.url.endsWith("/artifacts")) {
      res.end(
        JSON.stringify({
          run_id: id,
          api_version: catalog.apiVersion,
          schema_set_revision: catalog.schemaRevision,
          schema_version: "tilesim.bridge.artifact_manifest.v2",
          artifacts: [
            {
              artifact_id: "runtime-summary",
              contract_status: "supported",
              schema_identity: "tilesim.s1_runtime_event_summary.v1",
              bytes: Buffer.byteLength(body),
              sha256: createHash("sha256").update(body).digest("hex"),
            },
            { artifact_id: "tail-cause-chain", content_status: "expected_absence" },
          ],
          rejected_artifacts: [{ artifact_id: "metrics", reason: "unsupported_schema" }],
        }),
      );
    } else if (req.url.endsWith("/files/runtime-summary")) res.end(body);
    else if (req.url.endsWith("/runs"))
      res.end(
        JSON.stringify({
          runs: [
            { run_id: "run-active", status: "running" },
            { run_id: "run-b", status: "completed" },
            { run_id: "run-a", status: "completed" },
          ],
        }),
      );
    else res.end(JSON.stringify({ run_id: id, status: id === "run-active" ? "running" : "completed" }));
  });
  const run = (...args) => execute(process.execPath, [cli, ...base, "run", ...args]);
  const recent = await run("list", "--status", "completed", "--limit", "1");
  assert.deepEqual(JSON.parse(recent.stdout).runs, [{ run_id: "run-b", status: "completed" }]);
  const comparison = await run("compare", "--run-id", "run-a", "--against", "run-b");
  const { runs } = JSON.parse(comparison.stdout);
  assert.deepEqual(
    runs.map((row) => row.run_id),
    ["run-a", "run-b"],
  );
  assert.equal(runs[0].report.complete_events, 0);
  assert.match(comparison.stdout, /"complete_events":9007199254740993/);
  assert.equal(runs[0].evidence["tail-cause-chain"].state, "expected_absence");
  assert.equal(runs[0].evidence.metrics.reason, "unsupported_schema");
  assert.equal(runs[0].evidence.validation.state, "missing");
  assert.equal(JSON.parse((await run("summary", "--run-id", "run-active")).stdout).report, null);
  await assert.rejects(run("compare", "--run-id", "run-a", "--against", "run-a"), /distinct run IDs/);
  wrongRun = true;
  await assert.rejects(run("summary", "--run-id", "run-a"), /run ID mismatch/);
});

test("events delivers data while the SSE connection remains open", async (t) => {
  let response;
  const base = await fixture(t, (_req, res) => {
    response = res;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('id: 1\ndata: {"status":"running"}\n\n');
  });
  const child = spawn(process.execPath, [cli, ...base, "run", "events", "--run-id", "run-fixture"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  const completion = once(child, "close");
  const [chunk] = await Promise.race([
    once(child.stdout, "data"),
    delay(3000, undefined, { ref: false }).then(() => {
      throw new Error("SSE buffered until close");
    }),
  ]);
  assert.match(chunk.toString(), /id: 1/);
  response.end();
  assert.deepEqual(await completion, [0, null]);
});

function readiness(res, ready = true, rev = catalog.schemaRevision) {
  res.writeHead(200, { "X-TileSim-API-Version": catalog.apiVersion, "X-TileSim-Schema-Set-Revision": rev });
  res.end(JSON.stringify({ product: "tilesim", protocol: 1, execution_ready: ready }));
}

test("direct run never pairs, validates without submitting and checks replay hashes", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "tilesim-direct-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const output = path.join(folder, "replay.json");
  const modes = [];
  const run_id = "run-direct-test";
  const schema_identity = "tilesim.execution_replay.v1";
  const bytes = Buffer.from(JSON.stringify({ run_id, schema_version: schema_identity }));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let corrupt = true;
  const base = await fixture(t, async (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    if (req.url === "/api/public/availability") return readiness(res);
    assert.equal(req.url, "/api/public/simulate");
    assert.equal(req.method, "POST");
    let body = "";
    for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).scenario_id, "s1_des_example");
    const mode = req.headers["x-tilesim-mode"];
    modes.push(mode);
    if (mode === "validate") return res.end(JSON.stringify({ valid: true, submitted: false }));
    const record = {
      artifact_id: "execution-replay",
      content_status: "ready",
      contract_status: "supported",
      schema_identity,
      bytes: bytes.length,
      sha256: corrupt ? "bad" : sha256,
    };
    res.end(
      JSON.stringify({
        ephemeral: true,
        run: { run_id, status: "completed", scenario_id: "s1_des_example" },
        manifest: {
          run_id,
          schema_version: "tilesim.bridge.artifact_manifest.v2",
          api_version: catalog.apiVersion,
          schema_set_revision: catalog.schemaRevision,
          artifacts: [record],
        },
        artifacts: { "execution-replay": bytes.toString("base64") },
      }),
    );
  });
  const invoke = (...args) =>
    execute(process.execPath, [cli, ...base, ...args], {
      env: { ...process.env, HOME: folder, USERPROFILE: folder },
    });
  const call = (...args) => invoke("run", "simulate", ...args);
  assert.equal(JSON.parse((await call("--validate-only")).stdout).submitted, false);
  await assert.rejects(call("--output", output), /SHA-256 mismatch/);
  corrupt = false;
  const result = await call("--output", output);
  assert.equal(result.stderr, "");
  assert.equal(JSON.parse(result.stdout).replay.sha256, sha256);
  assert.deepEqual(readFileSync(output), bytes);
  await assert.rejects(call("--output", output), /new replay file/);
  const copy = path.join(folder, "later.json");
  await invoke("replay", "read", "--run-id", run_id, "--output", copy);
  assert.deepEqual(readFileSync(copy), bytes);
  assert.equal(JSON.parse((await invoke("run", "summary", "--run-id", run_id)).stdout).status, "completed");
  await assert.rejects(invoke("auth", "login"), /Unknown command/);
  assert.deepEqual(modes, ["validate", "replay", "replay"]);
});

test("site check uses only public availability and never assumes readiness", async (t) => {
  let mode = "ok";
  const base = await fixture(t, (req, res) => {
    assert.equal(req.url, "/api/public/availability");
    assert.equal(req.headers.authorization, undefined);
    if (mode === "html") return res.end("<html>Login</html>");
    if (mode === "legacy") {
      res.writeHead(401);
      return res.end();
    }
    readiness(res, mode !== "busy", mode === "stale" ? "outdated" : catalog.schemaRevision);
  });
  const call = () => execute(process.execPath, [cli, ...base, "site", "check"]);
  assert.equal(JSON.parse((await call()).stdout).state, "ready");
  for (const [key, expected] of Object.entries({
    busy: "not_ready",
    legacy: "unsupported",
    stale: "incompatible",
    html: "unverified",
  })) {
    mode = key;
    await assert.rejects(call(), (error) => error.code === 2 && JSON.parse(error.stdout).state === expected);
  }
});
