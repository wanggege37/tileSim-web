import { createHash, randomBytes } from "node:crypto";
import { isIPv4 } from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

export function siteOrigin(value, httpTrial = false) {
  let base;
  try {
    base = new URL(value);
  } catch {
    throw new Error("Provide the approved TileSim HTTPS origin.");
  }
  const desktop = base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (httpTrial) {
    const privateIP = /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(base.hostname);
    if (base.protocol !== "http:" || !isIPv4(base.hostname) || !privateIP || !base.port || value !== base.origin)
      throw new Error("--http-trial requires an exact private IPv4 HTTP origin and explicit port.");
  }
  if (!httpTrial && !desktop && base.protocol !== "https:") throw new Error("Remote TileSim sites require HTTPS.");
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash)
    throw new Error("Use a site origin without credentials, path, query or fragment.");
  if (!desktop && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    throw new Error("TileSim requires TLS certificate verification.");
  return base.origin;
}

export function messageFor(error) {
  const code = error.cause?.code ?? "";
  if (/CERT|TLS|SSL|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY_LEAF_SIGNATURE/.test(code))
    return "HTTPS certificate or TLS error. Check the hostname, certificate chain and organization CA.";
  if (error.httpStatus === 401) return "Authorization expired or missing. Start auth login again.";
  if (error.httpStatus === 403) return "Permission denied. Check the approved scope and operation.";
  return error.message;
}

function splitLine(line) {
  const parts = line.match(/"[^"]*"|'[^']*'|[^\s"']+|["']/g) ?? [];
  if (parts.some((part) => part === '"' || part === "'")) throw new Error("Unclosed quotation mark.");
  return parts.map((part) => (/^["']/.test(part) ? part.slice(1, -1) : part));
}

export async function login(value, catalog, execute, { httpTrial = false, localPersonal = false, agent = false } = {}) {
  const origin = siteOrigin(value, httpTrial);
  if (localPersonal && (origin !== value || !origin.startsWith("http://127.0.0.1:") || !new URL(origin).port))
    throw new Error("--local-personal requires the exact local personal site http://127.0.0.1:PORT.");
  if (!httpTrial && !localPersonal && !origin.startsWith("https://")) throw new Error("CLI pairing requires HTTPS.");
  const secret = randomBytes(32).toString("hex");
  const challenge = createHash("sha256").update(secret).digest("hex");
  const headers = { Authorization: "Bearer tscli_" + secret };
  const ops = catalog.commands["auth.login"].operations;
  const endpoint = (id) => origin + catalog.apiPath + ops.find((op) => op.id === id).path;
  const prompt = (message) => process.stderr.write(message + "\n");
  if (httpTrial || localPersonal)
    prompt("HTTP trial: traffic, credentials and results are unencrypted. Use non-sensitive data only.");
  let prompted = false;
  const deadline = Date.now() + 120000;
  let identity;
  while (Date.now() < deadline) {
    const response = await fetch(endpoint("cliSession"), {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) {
      if (!prompted) {
        if (response.headers.get("x-tilesim-schema-set-revision") !== catalog.schemaRevision)
          throw new Error("Check the site and use its current toolkit.");
        if (agent) {
          prompt("Agent approval link (2 minutes): " + origin + "/skill#agent=" + challenge);
        } else {
          prompt("Open " + origin + "/skill in your own browser. Approve this terminal within 2 minutes.");
          prompt("Pairing code: " + challenge);
        }
        prompted = true;
      }
      await response.body?.cancel();
      await delay(2000);
      continue;
    }
    if (!response.ok) throw new Error("Pairing unavailable (HTTP " + response.status + ").");
    if (response.headers.get("x-tilesim-schema-set-revision") !== catalog.schemaRevision)
      throw new Error("Site schema revision differs. Use the toolkit from this site.");
    identity = await response.json();
    break;
  }
  if (!identity) throw new Error("Pairing timed out. Start auth login again.");
  if (!/^[0-9a-f-]{36}$/.test(identity.grant_id) || !["manage", "read"].includes(identity.scope))
    throw new Error("Invalid pairing response.");
  headers["X-TileSim-Grant"] = identity.grant_id;
  const remaining = Date.parse(identity.expires_at) - Date.now();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const controller = new AbortController();
  const close = () => {
    controller.abort();
    lines.close();
  };
  process.once("SIGINT", close);
  const timer = setTimeout(close, Math.min(600000, Math.max(0, remaining)));
  timer.unref();
  try {
    prompt("Signed in as " + identity.username + " (" + identity.scope + "), until " + identity.expires_at);
    prompt(agent ? "Agent CLI ready." : "Check your account and scope. Type confirm to continue or exit to revoke.");
    let confirmed = agent;
    for await (const line of lines) {
      if (controller.signal.aborted) break;
      if (!line.trim()) continue;
      if (["exit", "logout", "auth logout"].includes(line.trim())) break;
      if (!confirmed) {
        if (line.trim() !== "confirm") {
          prompt("Type confirm to continue or exit to revoke.");
          continue;
        }
        confirmed = true;
        prompt("Enter site doctor, run list, help or exit.");
        continue;
      }
      try {
        await execute(splitLine(line), { origin, httpTrial, headers, signal: controller.signal });
      } catch (error) {
        prompt(JSON.stringify({ error: messageFor(error), http_status: error.httpStatus }));
        if (error.httpStatus === 401) break;
      }
    }
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", close);
    lines.close();
    process.stdin.pause();
    const response = await fetch(endpoint("logoutCli"), {
      headers,
      method: "DELETE",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
    if (!response?.ok && response?.status !== 401) {
      prompt("Logout could not be confirmed. Revoke CLI access on the site's /skill page.");
      process.exitCode = 2;
    }
  }
}
