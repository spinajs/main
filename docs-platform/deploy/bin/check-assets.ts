import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { PLAN_LIMITS, checkBudget, measureAssets } from "../src/asset-budget.ts";

const { values } = parseArgs({
  options: {
    dist: { type: "string" },
    plan: { type: "string", default: "free" },
  },
});
if (!values.dist) throw new Error("--dist is required");
const plan = values.plan;
if (plan !== "free" && plan !== "paid") throw new Error(`--plan must be free or paid, got ${plan}`);

const limits = PLAN_LIMITS[plan];
const report = await measureAssets(values.dist, limits);
const { errors, warnings } = checkBudget(report, limits);

const folders = Object.entries(report.filesByTopFolder)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 10)
  .map(([folder, count]) => `| ${folder} | ${count} |`);
const summary = [
  `### Static assets (${plan} plan)`,
  "",
  `${report.fileCount} files, ${(report.totalBytes / 1048576).toFixed(1)} MiB, limit ${limits.maxFiles} files`,
  "",
  "| folder | files |",
  "| --- | --- |",
  ...folders,
  "",
].join("\n");

console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
for (const warning of warnings) console.log(`::warning::${warning}`);
for (const error of errors) console.log(`::error::${error}`);
if (errors.length > 0) process.exitCode = 1;
