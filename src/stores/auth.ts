import { GeneratedBridgeClient } from "../contracts/generated/bridge-client";
import type { PersonalAccountResponse } from "../contracts/generated/bridge-contracts";

declare global {
  interface Window {
    tilesimAccount?: PersonalAccountResponse;
  }
}

export const httpTrial =
  globalThis.location?.protocol === "http:" &&
  document.querySelector<HTMLMetaElement>('meta[name="tilesim-http-trial"]')?.content === location.origin;

export const cliPairingFlag = httpTrial
  ? location.hostname === "127.0.0.1"
    ? "--local-personal"
    : "--http-trial"
  : "";

// Private HTTP origins lack randomUUID, but still provide secure random bytes.
function trialUUID(): ReturnType<Crypto["randomUUID"]> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const channel = "tilesim.account-changed";
export const accountApi = new GeneratedBridgeClient({
  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await fetch("/api" + path, {
      ...options,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
    });
    const payload = await response.json();
    if (!response.ok) {
      if (window.tilesimAccount && (response.status === 401 || response.status === 403)) window.location.reload();
      throw Object.assign(new Error(payload?.error?.message || "账号服务暂不可用。"), { status: response.status });
    }
    return payload as T;
  },
});

export function accountChanged() {
  try {
    localStorage.setItem(channel, crypto.randomUUID());
  } finally {
    // Preserve the original report, experiment or CLI pairing link after sign-in.
    if (window.tilesimAccount) window.location.replace("/");
    else window.location.reload();
  }
}

export async function startPersonalSession(): Promise<boolean> {
  if (location.protocol !== "https:" && !httpTrial) throw new Error("多人版需要 HTTPS");
  if (httpTrial && typeof crypto.randomUUID !== "function") {
    Object.defineProperty(crypto, "randomUUID", { value: trialUUID });
  }
  window.addEventListener("storage", (event) => {
    if (event.key === channel) window.location.replace("/");
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  try {
    const account = await accountApi.personalSession();
    if (!account.user_id || !account.workspace_id || !account.username) throw new Error("账号信息无效");
    window.tilesimAccount = account;
    return true;
  } catch (error) {
    if ((error as { status?: number }).status !== 401) throw error;
    return false;
  }
}

export async function personalLogout() {
  const result = await accountApi.logoutPersonalAccount();
  if (result.logged_out) accountChanged();
}
