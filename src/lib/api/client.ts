import { GeneratedBridgeClient } from "../../contracts/generated/bridge-client";
import { apiRequest } from "./transport";

export const generatedBridgeClient = new GeneratedBridgeClient({ request: apiRequest });

// A background read must never navigate away from a draft on session expiry.
export const probeBridgeClient = new GeneratedBridgeClient({
  request: (path, options) =>
    apiRequest(path, { ...options, headers: { "X-TileSim-Probe": "1" }, signal: AbortSignal.timeout(10_000) }, false),
});
