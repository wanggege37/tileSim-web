export function backendVersion(run: unknown): string {
  if (!run || typeof run !== "object" || !("backend_identity" in run)) return "";
  const identity = run.backend_identity as Record<string, unknown> | null;
  if (!identity || identity.versions_match === false || identity.state_digests_match === false) return "";
  const revision = identity.backend_revision || identity.source_revision || identity.build_revision;
  return typeof revision === "string" && /^[0-9a-f]{7,64}$/i.test(revision) ? revision : "";
}

export function comparableVersions(left: unknown, right: unknown) {
  const a = backendVersion(left);
  const b = backendVersion(right);
  if (!a || !b) return "unknown";
  if (a !== b) return "different";
  const identity = (run: unknown) => (run as { backend_identity: Record<string, unknown> }).backend_identity;
  for (const key of ["source_state_digest", "build_state_digest", "tilesim_cli_digest"]) {
    const x = identity(left)[key],
      y = identity(right)[key];
    if (x && y && x !== y) return "different";
    if (Boolean(x) !== Boolean(y)) return "unknown";
  }
  return "same";
}
