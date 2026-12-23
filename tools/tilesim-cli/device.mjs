import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdir } from "node:fs/promises";
import { parse } from "lossless-json";

const devicePath = (id) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("无效的设备配置。");
  return join(homedir(), ".tilesim", "devices", id + ".pem");
};

export async function enroll(site, agent, staged) {
  const { origin, registration } = site;
  if (!registration || site.edition !== "personal") throw new Error("需要个人版安装包。");
  const { device_id, ticket } = registration;
  const file = devicePath(device_id);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const public_key = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("hex");
  const response = await fetch(origin + "/api/skill/install", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_id, ticket, public_key, agent }),
  });
  if (!response.ok || (await response.json()).bound !== true)
    throw new Error("安装包已使用、过期或无法绑定，请从当前账号重新下载。");
  await mkdir(join(homedir(), ".tilesim", "devices"), { recursive: true, mode: 0o700 });
  await writeFile(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  await writeFile(join(staged, "tilesim-site.json"), JSON.stringify({ origin, edition: site.edition, device_id }));
}

export async function submit(site, action, body) {
  if (!site?.device_id || !["simulate", "import"].includes(action))
    throw new Error("请登录网页下载新版 Skill 并安装，完成设备绑定。");
  const route = "skill/" + action;
  const { device_id, origin } = site;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const message = [origin, route, device_id, timestamp, nonce, createHash("sha256").update(body).digest("hex")].join(
    "\n",
  );
  const key = await readFile(devicePath(device_id)).catch(() => {
    throw new Error("未找到本机设备密钥，请重新下载并安装。");
  });
  const signature = sign(null, Buffer.from(message), key).toString("hex");
  const response = await fetch(origin + "/api/" + route, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(85000),
    headers: {
      "Content-Type": "application/json",
      "X-TileSim-Device": [device_id, timestamp, nonce, signature].join("."),
    },
  }).catch(() => {
    throw new Error("提交结果未确认，请先在网页检查运行记录，避免重复提交。");
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error?.message || "提交失败，HTTP " + response.status);
  }
  return parse(await response.text());
}
