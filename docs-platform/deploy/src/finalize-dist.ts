import { access, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type DeployMode = "production" | "preview";

export interface FinalizeOptions {
  distDir: string;
  headersFile: string;
  mode: DeployMode;
  siteOrigin: string;
}

const HOSTING_FILES = ["_headers", "_redirects", "robots.txt"] as const;

export function parseMode(value: string | undefined): DeployMode {
  if (value === "production" || value === "preview") return value;
  throw new Error(`--mode must be "production" or "preview", got ${value === undefined ? "nothing" : JSON.stringify(value)}`);
}

export function parseOrigin(value: string | undefined): string {
  if (!value) throw new Error("--origin is required, e.g. https://docs.example.com");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error(`--origin must be a bare https origin, got ${value}`);
  }
  return url.origin;
}

export function robotsTxt(mode: DeployMode, siteOrigin: string): string {
  if (mode === "preview") return "User-agent: *\nDisallow: /\n";
  return `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap-index.xml\n`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function finalizeDist(options: FinalizeOptions): Promise<void> {
  if (!(await exists(join(options.distDir, "docs", "index.html")))) {
    throw new Error(`${options.distDir}/docs/index.html is missing: build the site or copy the placeholder first`);
  }
  for (const name of HOSTING_FILES) {
    const path = join(options.distDir, name);
    if (await exists(path)) {
      throw new Error(`${name} must not come from the site build, lane dh writes it: ${path}`);
    }
  }
  await copyFile(options.headersFile, join(options.distDir, "_headers"));
  await writeFile(join(options.distDir, "robots.txt"), robotsTxt(options.mode, options.siteOrigin));
}
