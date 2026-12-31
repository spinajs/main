import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finalizeDist, parseMode, parseOrigin } from "../src/finalize-dist.ts";

let root: string;
let dist: string;
let headersFile: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dh-finalize-"));
  dist = join(root, "dist");
  headersFile = join(root, "_headers");
  await mkdir(join(dist, "docs"), { recursive: true });
  await writeFile(join(dist, "docs", "index.html"), "<h1>docs</h1>");
  await writeFile(headersFile, "/*.md\n  Content-Type: text/markdown; charset=utf-8\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("finalizeDist", () => {
  it("writes production robots with the sitemap", async () => {
    await finalizeDist({ distDir: dist, headersFile, mode: "production", siteOrigin: "https://docs.example.com" });
    expect(await readFile(join(dist, "robots.txt"), "utf8")).toBe(
      "User-agent: *\nAllow: /\n\nSitemap: https://docs.example.com/sitemap-index.xml\n",
    );
    expect(await readFile(join(dist, "_headers"), "utf8")).toContain("text/markdown");
  });

  it("blocks crawlers on previews", async () => {
    await finalizeDist({ distDir: dist, headersFile, mode: "preview", siteOrigin: "https://docs.example.com" });
    expect(await readFile(join(dist, "robots.txt"), "utf8")).toBe("User-agent: *\nDisallow: /\n");
  });

  it("refuses a robots.txt from the site build", async () => {
    await writeFile(join(dist, "robots.txt"), "User-agent: *\n");
    await expect(
      finalizeDist({ distDir: dist, headersFile, mode: "production", siteOrigin: "https://docs.example.com" }),
    ).rejects.toThrow(/robots\.txt must not come from the site build/);
  });

  it("keeps the redirects of the site build", async () => {
    await writeFile(join(dist, "_redirects"), "/old/ /new/ 301\n");
    await finalizeDist({ distDir: dist, headersFile, mode: "production", siteOrigin: "https://docs.example.com" });
    expect(await readFile(join(dist, "_redirects"), "utf8")).toBe("/old/ /new/ 301\n");
  });

  it("refuses a dist without the docs home", async () => {
    await rm(join(dist, "docs", "index.html"));
    await expect(
      finalizeDist({ distDir: dist, headersFile, mode: "production", siteOrigin: "https://docs.example.com" }),
    ).rejects.toThrow(/docs\/index\.html is missing/);
  });
});

describe("parseOrigin", () => {
  it("accepts a bare https origin", () => {
    expect(parseOrigin("https://docs.example.com/")).toBe("https://docs.example.com");
  });

  it("rejects a path or plain http", () => {
    expect(() => parseOrigin("https://docs.example.com/v4")).toThrow(/bare https origin/);
    expect(() => parseOrigin("http://docs.example.com")).toThrow(/bare https origin/);
  });
});

describe("parseMode", () => {
  it("rejects unknown modes", () => {
    expect(() => parseMode("staging")).toThrow(/"production" or "preview"/);
  });
});
