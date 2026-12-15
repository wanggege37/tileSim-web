import assert from "node:assert/strict";
import {execFile, spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import {test} from "node:test";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {readFileSync} from "node:fs";

const cli = fileURLToPath(new URL("./tilesim.mjs", import.meta.url));
const catalog = JSON.parse(readFileSync(new URL("./commands.generated.json", import.meta.url)));
const execute = promisify(execFile);

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return ["--base-url", "http://127.0.0.1:" + server.address().port];
}

test("rejects artifact corruption and keeps large integer precision", async t => {
  const runId = "run-fixture";
  const body = '{"run_id":"run-fixture","contract_version":"contract.v1","schema_version":"schema.v1","a/b":[{"~ps":9007199254740993,"zero":0}]}';
  let corrupted = false;
  const base = await fixture(t, (req,res) => {
    if (req.url.endsWith("/artifacts")) {
      res.end(JSON.stringify({
        run_id: runId, api_version: catalog.apiVersion, schema_set_revision: catalog.schemaRevision,
        schema_version: "tilesim.bridge.artifact_manifest.v2",
        artifacts: [{artifact_id: "metrics", schema_identity: "contract.v1",
          bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex")}],
      }));
    } else res.end(corrupted ? body.replace("9007199254740993","9007199254740994") : body);
  });
  const args = [cli, ...base, "artifact", "get", "--run-id", runId, "--artifact-id", "metrics"];
  assert.match((await execute(process.execPath,args)).stdout,/9007199254740993/);
  const selected = [...args,"--pointer","/a~1b/0/~0ps","--with-source"];
  const {stdout} = await execute(process.execPath,selected);
  assert.match(stdout,/"value":9007199254740993/);
  assert.deepEqual(JSON.parse(stdout).source, {
    run_id: runId, artifact_id: "metrics", sha256: createHash("sha256").update(body).digest("hex"), pointer: "/a~1b/0/~0ps",
  });
  assert.equal((await execute(process.execPath,[...args,"--pointer","/a~1b/0/zero"])).stdout.trim(),"0");
  for (const pointer of ["/a~1b/-1", "/a~1b/00", "/a~1b/length", "/a~1b/0/~0ps/value", "/~2"]) {
    await assert.rejects(execute(process.execPath,[...args,"--pointer",pointer]), /JSON Pointer/);
  }
  corrupted = true;
  await assert.rejects(execute(process.execPath,[...args,"--pointer","/a~1b/0/zero"]),/SHA-256 mismatch/);
  await assert.rejects(execute(process.execPath,args), error => error.code === 2 && /SHA-256 mismatch/.test(error.stderr));
});

test("wait resumes SSE and tolerates a transient polling failure", async t => {
  const resume = [];
  const base = await fixture(t, (req,res) => {
    if (req.url.endsWith("/events")) {
      resume.push(req.headers["last-event-id"]);
      res.writeHead(200, {"Content-Type": "text/event-stream"});
      res.end('id: 1\ndata: {"status":"running"}\n\n');
    } else if (resume.length === 1) {
      res.writeHead(503);
      res.end('{"error":"temporarily unavailable"}');
    } else res.end('{"run_id":"run-fixture","status":"incomplete"}');
  });
  await assert.rejects(execute(process.execPath,[cli,...base,"run","wait","--run-id","run-fixture","--timeout","5"]),
    error => error.code === 3 && JSON.parse(error.stdout).status === "incomplete");
  assert.deepEqual(resume,[undefined,"1"]);
});

test("run summary and compare preserve evidence states, exact integers, ordering and run binding", async t => {
  let wrongRun = false;
  const base = await fixture(t, (req, res) => {
    const id = req.url.split("/")[3];
    const body = '{"schema_version":"tilesim.s1_runtime_event_summary.v1","run_id":"' +
      (wrongRun ? "run-other" : id) + '","complete_events":' + (id === "run-a" ? "0" : "9007199254740993") + '}';
    if (req.url.endsWith("/artifacts")) {
      res.end(JSON.stringify({
        run_id: id, api_version: catalog.apiVersion, schema_set_revision: catalog.schemaRevision,
        schema_version: "tilesim.bridge.artifact_manifest.v2",
        artifacts: [
          {artifact_id: "runtime-summary", contract_status: "supported", schema_identity: "tilesim.s1_runtime_event_summary.v1",
            bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex")},
          {artifact_id: "tail-cause-chain", content_status: "expected_absence"},
        ],
        rejected_artifacts: [{artifact_id: "metrics", reason: "unsupported_schema"}],
      }));
    } else if (req.url.endsWith("/files/runtime-summary")) res.end(body);
    else if (req.url.endsWith("/runs")) res.end(JSON.stringify({runs: [
      {run_id: "run-active", status: "running"}, {run_id: "run-b", status: "completed"}, {run_id: "run-a", status: "completed"},
    ]}));
    else res.end(JSON.stringify({run_id: id, status: id === "run-active" ? "running" : "completed"}));
  });
  const run = (...args) => execute(process.execPath, [cli, ...base, "run", ...args]);
  const recent = await run("list", "--status", "completed", "--limit", "1");
  assert.deepEqual(JSON.parse(recent.stdout).runs, [{run_id: "run-b", status: "completed"}]);
  const comparison = await run("compare", "--run-id", "run-a", "--against", "run-b");
  const {runs} = JSON.parse(comparison.stdout);
  assert.deepEqual(runs.map(row => row.run_id), ["run-a", "run-b"]);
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

test("events delivers data while the SSE connection remains open", async t => {
  let response;
  const base = await fixture(t, (_req,res) => {
    response = res;
    res.writeHead(200, {"Content-Type": "text/event-stream"});
    res.write('id: 1\ndata: {"status":"running"}\n\n');
  });
  const child = spawn(process.execPath,[cli,...base,"run","events","--run-id","run-fixture"],{stdio:["ignore","pipe","pipe"]});
  t.after(() => child.kill());
  const completion = once(child,"close");
  const [chunk] = await Promise.race([
    once(child.stdout,"data"),
    delay(3000,undefined,{ref:false}).then(() => {throw new Error("SSE buffered until close");}),
  ]);
  assert.match(chunk.toString(),/id: 1/);
  response.end();
  assert.deepEqual(await completion,[0,null]);
});

test("personal pairing defaults to HTTPS, even on loopback", async () => {
  for (const [site, command, reason] of [
    ["http://example.invalid", ["run", "list"], /require HTTPS/],
    ["http://127.0.0.1", ["auth", "login"], /pairing requires HTTPS/],
    ["https://example.invalid/path", ["auth", "login"], /site origin/],
  ]) {
    await assert.rejects(execute(process.execPath, [cli, "--base-url", site, ...command]),
      error => error.code === 2 && reason.test(error.stderr) && !error.stderr.includes("Pairing code"));
  }
});

test("local personal pairing is opt-in, restricted to an explicit numeric loopback origin and port", async () => {
  for (const origin of ["http://127.0.0.1", "http://localhost:5184", "http://127.0.0.1:5184/", "https://example.invalid"]) {
    await assert.rejects(execute(process.execPath, [cli, "--base-url", origin, "--local-personal", "auth", "login"]),
      /exact local personal site/);
  }
  await assert.rejects(execute(process.execPath, [cli, "--base-url", "http://127.0.0.1:5184", "--local-personal", "--http-trial", "auth", "login"]), /without --http-trial/);
});

test("HTTP trial pairing is explicit and limited to canonical private IPv4 origins", async () => {
  const {siteOrigin} = await import("./login.mjs");
  for (const site of ["http://10.1.2.3:5175", "http://172.31.1.2:9000", "http://192.168.0.1:8000"]) {
    assert.equal(siteOrigin(site, true), site);
    assert.throws(() => siteOrigin(site), /require HTTPS/);
  }
  for (const site of ["http://10.1.2.3:5175/", "http://10.1.2.3", "http://10.example:5175",
      "http://172.32.0.1:5175", "http://127.0.0.1:5175", "http://user@10.1.2.3:5175", "https://10.1.2.3:5175"]) {
    assert.throws(() => siteOrigin(site, true), /private IPv4/);
  }
  await assert.rejects(execute(process.execPath, [cli, "--base-url", "http://10.1.2.3:5175", "--http-trial", "run", "list"]),
    /only available with auth login/);
});
