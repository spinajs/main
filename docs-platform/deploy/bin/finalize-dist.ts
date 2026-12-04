import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { finalizeDist, parseMode, parseOrigin } from "../src/finalize-dist.ts";

const { values } = parseArgs({
  options: {
    dist: { type: "string" },
    mode: { type: "string" },
    origin: { type: "string" },
  },
});
if (!values.dist) throw new Error("--dist is required");
const mode = parseMode(values.mode);

await finalizeDist({
  distDir: values.dist,
  headersFile: fileURLToPath(new URL("../static/_headers", import.meta.url)),
  mode,
  siteOrigin: parseOrigin(values.origin),
});
console.log(`finalized ${values.dist} for ${mode}`);
