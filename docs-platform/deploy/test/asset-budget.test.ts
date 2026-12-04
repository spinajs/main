import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBudget, measureAssets } from "../src/asset-budget.ts";

let dist: string;

beforeEach(async () => {
  dist = await mkdtemp(join(tmpdir(), "dh-assets-"));
});

afterEach(async () => {
  await rm(dist, { recursive: true, force: true });
});

describe("measureAssets", () => {
  it("counts nested files per top folder", async () => {
    await mkdir(join(dist, "di", "01-registering-services"), { recursive: true });
    await writeFile(join(dist, "index.html"), "<h1>docs</h1>");
    await writeFile(join(dist, "di", "01-registering-services", "index.html"), "<h1>di</h1>");
    await writeFile(join(dist, "di", "01-registering-services.md"), "# di");
    const report = await measureAssets(dist, { maxFiles: 10, maxFileBytes: 1024 });
    expect(report.fileCount).toBe(3);
    expect(report.filesByTopFolder).toEqual({ "(root)": 1, di: 2 });
  });

  it("lists files above the size limit", async () => {
    await writeFile(join(dist, "big.bin"), Buffer.alloc(2048));
    const report = await measureAssets(dist, { maxFiles: 10, maxFileBytes: 1024 });
    expect(report.oversized).toEqual(["big.bin"]);
  });
});

describe("checkBudget", () => {
  const limits = { maxFiles: 10, maxFileBytes: 1024 };
  const report = (fileCount: number) => ({ fileCount, totalBytes: 0, oversized: [], filesByTopFolder: {} });

  it("fails above the file limit", () => {
    expect(checkBudget(report(11), limits).errors).toHaveLength(1);
  });

  it("warns above the warn ratio", () => {
    const result = checkBudget(report(8), limits);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("75%");
  });

  it("passes below the warn ratio", () => {
    expect(checkBudget(report(7), limits)).toEqual({ errors: [], warnings: [] });
  });
});
