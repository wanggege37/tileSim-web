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
  const body = '{"run_id":"run-fixture","contract_version":"contract.v1","schema_version":"schema.v1","ps":9007199254740993}';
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
  corrupted = true;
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

test("personal pairing requires a verified HTTPS origin, even on loopback", async () => {
  for (const [site, command, reason] of [
    ["http://example.invalid", ["run", "list"], /require HTTPS/],
    ["http://127.0.0.1", ["auth", "login"], /pairing requires HTTPS/],
    ["https://example.invalid/path", ["auth", "login"], /site origin/],
  ]) {
    await assert.rejects(execute(process.execPath, [cli, "--base-url", site, ...command]),
      error => error.code === 2 && reason.test(error.stderr) && !error.stderr.includes("Pairing code"));
  }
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
