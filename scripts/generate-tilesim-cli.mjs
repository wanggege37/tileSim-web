import {readFileSync, writeFileSync} from "node:fs";
import { canonicalBridgeRevision } from "./bridge-schema-revision.mjs";
import Ajv2020 from "ajv/dist/2020.js";

const read = url => JSON.parse(readFileSync(url, "utf8"));
const catalogUrl = new URL("../docs/contracts/tilesim-capability-list.json", import.meta.url);
const catalog = read(catalogUrl);
const ajv = new Ajv2020({strict: false, validateFormats: false});
const validate = ajv.compile(read(new URL(catalog.$schema, catalogUrl)));
if (!validate(catalog)) throw new Error(JSON.stringify(validate.errors));
const openapi = read(new URL(catalog.contract.openapi, catalogUrl));
const resolve = value => value.$ref?.startsWith("#/")
  ? value.$ref.slice(2).split("/").reduce((current, key) => current[key], openapi)
  : value;
const operations = new Map();
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const method of ["get", "post", "delete"]) {
    const op = item[method];
    if (!op?.operationId) continue;
    const parameters = new Map();
    for (const param of [...(item.parameters ?? []), ...(op.parameters ?? [])].map(resolve)) {
      parameters.set(param.in + ":" + param.name, param);
    }
    operations.set(op.operationId, {method: method.toUpperCase(), path,
      parameters: [...parameters.values()],
      bodyRequired: op.requestBody?.required ?? false});
  }
}
const adapters = new Set(["experiment.validate", "experiment.design_space", "run.wait", "run.summary", "run.compare", "artifact.get", "replay.read"]);
const commands = {};
for (const [id, cap] of Object.entries(catalog.capabilities)) {
  for (const op of [...(cap.operation_ids ?? []), ...(cap.probe_operation_ids ?? []), ...(cap.contract_only_operation_ids ?? [])]) {
    if (!operations.has(op)) throw new Error(id + " references unknown operation " + op);
  }
  if (cap.transport === "browser" || cap.generation === "disabled") continue;
  if ((cap.generation === "manual" || cap.effect === "write" && cap.transport === "composite") && !adapters.has(id)) continue;
  commands[id] = {summary: cap.summary, effect: cap.effect, generation: cap.generation,
    ...(cap.requirements ? {requirements: cap.requirements} : {}),
    operations: cap.operation_ids.map(id => ({id, ...operations.get(id)}))};
}
const revision = canonicalBridgeRevision();
if (catalog.contract.schema_set_revision !== revision) {
  if (process.argv.includes("--check")) throw new Error("Bridge contracts changed. Run pnpm cli:generate");
  const source = readFileSync(catalogUrl, "utf8");
  const updated = source.replace(/("schema_set_revision"\s*:\s*")sha256:[0-9a-f]{64}"/u, '$1' + revision + '"');
  if (JSON.parse(updated).contract.schema_set_revision !== revision) throw new Error("Invalid CLI catalog revision");
  writeFileSync(catalogUrl, updated);
}
const output = JSON.stringify({apiVersion: catalog.contract.api_version,
  schemaRevision: revision,
  apiPath: openapi.servers[0].url, commands}, null, 2) + "\n";
const target = new URL("../tools/tilesim-cli/commands.generated.json", import.meta.url);
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== output) throw new Error("TileSim CLI command catalog is stale");
} else writeFileSync(target, output);
