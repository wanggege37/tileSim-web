import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../bridge/", import.meta.url));

export function canonicalBridgeRevision() {
  for (const executable of ["python", "python3"]) {
    try {
      const value = execFileSync(
        executable,
        [
          "-c",
          "from pathlib import Path; from contracts.schema_set import compute_schema_set_revision; import sys; print(compute_schema_set_revision(Path(sys.argv[1])))",
          "contracts",
        ],
        {
          cwd: bridge,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (/^sha256:[0-9a-f]{64}$/u.test(value)) return value;
    } catch {
      // Try the platform's alternate Python executable below.
    }
  }
  throw new Error("Unable to compute canonical Bridge schema-set revision. Python is required.");
}
