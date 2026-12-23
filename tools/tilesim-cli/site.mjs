import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";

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
  return error.message;
}

export function loadSite(root = new URL("../../", import.meta.url)) {
  let config;
  try {
    config = JSON.parse(readFileSync(new URL("tilesim-site.json", root), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("站点设置无法读取，请从目标站点重新下载工具包。", { cause: error });
  }
  const { origin, edition } = config;
  if (typeof origin !== "string" || !["desktop", "personal"].includes(edition))
    throw new Error("站点设置无效，请从目标站点重新下载。");
  const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(origin);
  const httpTrial = !local && origin.startsWith("http:");
  if (
    siteOrigin(origin, httpTrial) !== origin ||
    (edition === "desktop" && !local) ||
    (edition === "personal" && local && !origin.startsWith("http://127.0.0.1:"))
  )
    throw new Error("站点地址与版本不匹配，请核对下载来源。");
  return { origin, edition, httpTrial,
    ...(config.registration ? { registration: config.registration } : {}),
    ...(config.device_id ? { device_id: config.device_id } : {}),
    localPersonal: local && edition === "personal" };
}

export async function checkSite(origin, catalog) {
  const report = { site: origin, cli: "ready", connection: "unknown", compatibility: "unknown", simulation: "unknown" };
  try {
    const endpoint = catalog.commands["site.check"].operations[0].path;
    const response = await fetch(origin + catalog.apiPath + endpoint, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const unsupported = [401, 403, 404].includes(response.status);
      return {
        ...report,
        connection: "reachable",
        state: unsupported ? "unsupported" : "unavailable",
        http_status: response.status,
        summary: unsupported ? "站点可达，未提供公开检查，仿真状态未知。" : "站点暂时无法提供服务，请稍后重试。",
      };
    }
    const value = await response.json();
    if (value?.product !== "tilesim" || value.protocol !== 1 || typeof value.execution_ready !== "boolean")
      throw new Error("unexpected response");
    report.connection = "reachable";
    if (
      response.headers.get("x-tilesim-api-version") !== catalog.apiVersion ||
      response.headers.get("x-tilesim-schema-set-revision") !== catalog.schemaRevision
    )
      return {
        ...report,
        state: "incompatible",
        compatibility: "mismatch",
        summary: "版本不匹配，请从本站更新工具包。",
      };
    report.compatibility = "supported";
    report.simulation = value.execution_ready ? "ready" : "not_ready";
    return {
      ...report,
      state: report.simulation,
      summary: value.execution_ready
        ? "已连接，版本匹配，仿真服务已就绪。未读取个人数据，未提交实验。"
        : "站点已连接，仿真服务尚未就绪。",
    };
  } catch (error) {
    return {
      ...report,
      state: error.name === "TimeoutError" ? "timeout" : "unverified",
      summary: "未能确认 TileSim 站点，请检查站点地址和网络连接。",
    };
  }
}
