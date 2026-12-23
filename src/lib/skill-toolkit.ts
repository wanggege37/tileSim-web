import { bridgePaths } from "../contracts/generated/bridge-client";
import { configureToolkit, type Registration } from "./configure-toolkit";

async function configureWindows(bytes: ArrayBuffer, edition: string, registration?: Registration) {
  const worker = new Worker(new URL("./skill-toolkit.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<ArrayBuffer>) => resolve(event.data);
      worker.onerror = () => reject(new Error("Windows toolkit packaging failed"));
      worker.postMessage({ bytes, edition, registration, origin: location.origin }, [bytes]);
    });
  } finally {
    worker.terminate();
  }
}

export async function downloadToolkit(url: string, personal: boolean, windows = false) {
  const response = await fetch(url, { credentials: "omit", redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("Download failed");
  const bytes = await response.arrayBuffer();
  const edition = personal ? "personal" : "desktop";
  let registration: Registration | undefined;
  if (personal) {
    const issued = await fetch("/api" + bridgePaths.issueSkillTicket(), {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "X-TileSim-Account": window.tilesimAccount?.user_id ?? "" },
    });
    if (!issued.ok) throw new Error("Account unavailable");
    const { ticket, device_id } = await issued.json();
    if (!/^[0-9a-f]{64}$/.test(ticket) || !/^[0-9a-f-]{36}$/.test(device_id)) throw new Error("Bad ticket");
    registration = { ticket, device_id };
  }
  const data = windows
    ? await configureWindows(bytes, edition, registration)
    : new Uint8Array(configureToolkit(new Uint8Array(bytes), edition, location.origin, false, registration));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data], { type: "application/zip" }));
  link.download = "tilesim-skill.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
