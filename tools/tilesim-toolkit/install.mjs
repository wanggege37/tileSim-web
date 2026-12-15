import { cp } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const targets = {
  codex: process.env.CODEX_HOME || path.join(homedir(), ".codex"),
  claude: process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"),
};

try {
  const { values } = parseArgs({ options: { agent: { type: "string" }, "skills-dir": { type: "string" } } });
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 3)) throw new Error("Install Node.js 20.3 or later first.");
  const agent = values.agent ?? "both";
  if (agent !== "both" && !Object.hasOwn(targets, agent)) {
    throw new Error("Use --agent codex, --agent claude, or --agent both.");
  }
  if (values["skills-dir"] !== undefined && (!values["skills-dir"].trim() || values.agent !== undefined)) {
    throw new Error("Specify a nonempty --skills-dir on its own, or use --agent.");
  }

  const destinations = values["skills-dir"]
    ? [path.resolve(values["skills-dir"], "tilesim-cli")]
    : (agent === "both" ? Object.keys(targets) : [agent]).map((name) =>
        path.resolve(targets[name], "skills", "tilesim-cli"),
      );
  const source = fileURLToPath(new URL("./tilesim-cli/", import.meta.url));
  for (const destination of destinations) {
    await cp(source, destination, { recursive: true });
    console.log(destination);
  }
  console.log("Installed TileSim CLI and Skill. Start a new agent chat and ask it to check TileSim availability.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
