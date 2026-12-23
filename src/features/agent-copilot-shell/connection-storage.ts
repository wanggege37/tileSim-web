import { gcm } from "@noble/ciphers/aes.js";
import { bytesToHex, hexToBytes } from "@noble/ciphers/utils.js";
import { bridgePaths } from "../../contracts/generated/bridge-client";
import { accountKey } from "../../lib/account-storage";
import type { AssistantConnection } from "../../lib/api/assistant";

const scope = () => accountKey("tilesim.assistant.connection.v1");
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const encode = (value: string) => new TextEncoder().encode(value);

// Private HTTP origins have no SubtleCrypto. Personal mode keeps only
// ciphertext and a per-save salt locally. The login gates the second half.
async function personalCipher(salt: string, iv: Uint8Array, name: string) {
  const response = await fetch("/api" + bridgePaths.personalSession(), {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { "X-TileSim-Settings-Salt": salt, "X-TileSim-Account": window.tilesimAccount!.user_id },
  });
  const key = response.headers.get("X-TileSim-Settings-Key");
  if (!response.ok || !key || name !== scope()) throw new Error("Settings unavailable");
  return gcm(hexToBytes(key), iv, encode(name));
}

// On loopback the device key is a non-exportable CryptoKey in IndexedDB.
async function desktopKey(name: string, create: boolean) {
  const fresh = create
    ? await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    : null;
  return new Promise<CryptoKey>((resolve, reject) => {
    const request = indexedDB.open("tilesim-assistant", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("keys", "readwrite");
      const store = tx.objectStore("keys");
      const read = store.get(name);
      read.onsuccess = () => {
        if (!read.result && fresh) store.put(fresh, name);
      };
      tx.oncomplete = () => {
        db.close();
        const key = read.result || fresh;
        if (key) resolve(key);
        else reject(new Error("Key missing"));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

export function hasSavedConnection() {
  return !!localStorage.getItem(scope());
}

export function forgetConnection() {
  localStorage.removeItem(scope());
}

export async function saveConnection(connection: AssistantConnection, stillActive = () => true) {
  const name = scope();
  const iv = random(12);
  const salt = bytesToHex(random(16));
  const bytes = encode(JSON.stringify(connection));
  const ciphertext =
    import.meta.env.MODE === "personal"
      ? (await personalCipher(salt, iv, name)).encrypt(bytes)
      : new Uint8Array(
          await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: encode(name) },
            await desktopKey(name, true),
            bytes,
          ),
        );
  if (stillActive())
    localStorage.setItem(name, JSON.stringify({ iv: bytesToHex(iv), salt, ciphertext: bytesToHex(ciphertext) }));
}

export async function restoreConnection(): Promise<AssistantConnection | null> {
  const name = scope();
  const saved = localStorage.getItem(name);
  if (!saved) return null;
  const record = JSON.parse(saved);
  const iv = new Uint8Array(hexToBytes(record.iv));
  const data = new Uint8Array(hexToBytes(record.ciphertext));
  const bytes =
    import.meta.env.MODE === "personal"
      ? (await personalCipher(record.salt, iv, name)).decrypt(data)
      : await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: encode(name) },
          await desktopKey(name, false),
          data,
        );
  if (localStorage.getItem(name) !== saved) return null;
  return JSON.parse(new TextDecoder().decode(bytes));
}
