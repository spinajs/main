import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runSmoke } from "../src/smoke.ts";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    "deep-page": { type: "string", default: "/di/01-registering-services/" },
    "raw-page": { type: "string", default: "/di/01-registering-services.md" },
    mcp: { type: "string" },
    "mcp-protocol": { type: "boolean", default: false },
    cors: { type: "boolean", default: false },
    "mcp-only": { type: "boolean", default: false },
    "full-site": { type: "boolean", default: false },
  },
});
if (!values.origin) throw new Error("--origin is required");

const results = await runSmoke({
  origin: values.origin,
  deepPage: values["deep-page"],
  rawPage: values["raw-page"],
  mcpEndpoint: values.mcp ? new URL(values.mcp, values.origin).href : undefined,
  checkMcpProtocol: values["mcp-protocol"],
  checkCors: values.cors,
  mcpOnly: values["mcp-only"],
  fullSite: values["full-site"],
});

const table = [
  `### Smoke test ${values.origin}`,
  "",
  "| check | result | detail |",
  "| --- | --- | --- |",
  ...results.map((r) => `| ${r.name} | ${r.ok ? "pass" : "FAIL"} | ${r.detail.replaceAll("|", "\\|")} |`),
  "",
].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
