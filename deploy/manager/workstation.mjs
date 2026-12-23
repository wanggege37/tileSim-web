// Launch the manager in its own Edge window. Neither a password nor a session token goes into the URL.
import { chromium } from "playwright-core";
import { X509Certificate, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import https from "node:https";
import { once } from "node:events";
import { Buffer } from "node:buffer";
import process from "node:process";
import console from "node:console";

const origin = "https://10.26.65.251:5176";
const access = join(process.env.LOCALAPPDATA, "TileSim", "DeploymentAccess");
const cert = new X509Certificate(readFileSync(join(access, "tilesim-manager.crt")));
const pin = createHash("sha256")
  .update(cert.publicKey.export({ type: "spki", format: "der" }))
  .digest("base64");
const check = process.argv.includes("--check");

function signIn() {
  const row = readFileSync(join(access, "accounts.txt"), "utf8")
    .split(/\r?\n/)
    .find((s) => /^admin\s+/.test(s));
  if (!row) throw Error("account");
  const body = JSON.stringify({ user: "admin", password: row.trim().split(/\s+/)[1] });
  return new Promise((resolve, reject) => {
    const request = https.request(
      origin + "/login",
      {
        ca: cert.toString(),
        method: "POST",
        agent: false,
        timeout: 10000,
        headers: { Origin: origin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      },
      (response) => {
        response.resume();
        const token = /^__Host-tsmanager=([\w-]+);/.exec(response.headers["set-cookie"]?.[0] || "");
        if (response.statusCode !== 200 || !token) reject(Error("login"));
        else resolve(token[1]);
      },
    );
    request.on("timeout", () => request.destroy(Error("timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

async function open() {
  const value = await signIn();
  const browser = await chromium.launch({
    channel: "msedge",
    chromiumSandbox: true,
    headless: check,
    args: ["--ignore-certificate-errors-spki-list=" + pin, "--no-proxy-server", "--start-maximized"],
  });
  try {
    const context = await browser.newContext({ viewport: null });
    await context.addCookies([
      { name: "__Host-tsmanager", value, url: origin + "/", secure: true, httpOnly: true, sameSite: "Strict" },
    ]);
    const page = await context.newPage();
    await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.locator("#shell").waitFor({ timeout: 12000 });
    if ((await page.locator("#role").innerText()) !== "部署管理员") throw Error("role");
    if (check) {
      await page.locator("[data-tab=tasks]").click();
      await page.locator("#jobs tbody tr").first().waitFor();
      console.log("5176 admin sign-in and task view OK");
      await page.locator("#logout").click();
      await page.locator("#gate").waitFor();
    } else {
      await once(page, "close");
    }
  } finally {
    await browser.close();
  }
}
open().catch((error) => {
  console.error("Manager sign-in failed", error.code || error.name);
  process.exitCode = 1;
});
