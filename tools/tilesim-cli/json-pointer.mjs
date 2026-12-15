import { LosslessNumber } from "lossless-json";

// Resolve only JSON members. Arrays use canonical zero-based indices (RFC 6901).
export function atPointer(value, pointer) {
  if (pointer === "") return value;
  if (typeof pointer !== "string" || !pointer.startsWith("/") || /~(?![01])/.test(pointer))
    throw new Error("Invalid JSON Pointer");
  for (const token of pointer.slice(1).split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      !value ||
      typeof value !== "object" ||
      value instanceof LosslessNumber ||
      (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) ||
      !Object.hasOwn(value, key)
    )
      throw new Error("JSON Pointer does not resolve");
    value = value[key];
  }
  return value;
}

// Only call after verifying the artifact against its manifest entry.
export function artifactSlice(runId, entry, value, pointer = "") {
  return {
    source: { run_id: runId, artifact_id: entry.artifact_id, sha256: entry.sha256, pointer },
    value: atPointer(value, pointer),
  };
}
