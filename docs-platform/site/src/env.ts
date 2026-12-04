import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

export type MermaidMode = 'svg' | 'source';

export interface SiteSettings {
  repoRoot: string;
  docsDir: string;
  outDir: string | undefined;
  astroCacheDir: string | undefined;
  siteOrigin: string;
  repoUrl: string;
  editBranch: string | undefined;
  mermaid: MermaidMode;
  mermaidCacheDir: string;
}

export type SiteEnv = Readonly<Record<string, string | undefined>>;

const TRAILING_SLASHES = /\/+$/;

export function readSiteSettings(env: SiteEnv, siteDir: string): SiteSettings {
  const repoRoot = resolve(siteDir, env.DOCS_REPO_ROOT ?? '../..');
  return {
    repoRoot,
    docsDir: join(repoRoot, 'docs'),
    outDir: env.DOCS_OUT_DIR,
    astroCacheDir: env.DOCS_ASTRO_CACHE_DIR,
    siteOrigin: (env.DOCS_SITE_ORIGIN ?? 'https://docs.example.com').replace(TRAILING_SLASHES, ''),
    repoUrl: (env.DOCS_REPO_URL ?? 'https://github.com/spinajs/main').replace(TRAILING_SLASHES, ''),
    // Production deploys build from v4 too (contract C9), so edit links point at the branch that is live.
    editBranch: env.DOCS_EDIT_BRANCH === '' ? undefined : (env.DOCS_EDIT_BRANCH ?? 'v4'),
    mermaid: mermaidMode(env.DOCS_MERMAID),
    mermaidCacheDir: resolve(siteDir, env.DOCS_MERMAID_CACHE_DIR ?? 'node_modules/.cache/docs-mermaid'),
  };
}

function mermaidMode(value: string | undefined): MermaidMode {
  if (value === undefined || value === 'svg') return 'svg';
  if (value === 'source') return 'source';
  throw new Error(`DOCS_MERMAID must be "svg" or "source", got "${value}"`);
}

const runGit = promisify(execFile);

export async function resolveRepoRef(env: SiteEnv, repoRoot: string): Promise<string> {
  if (env.DOCS_REPO_REF !== undefined && env.DOCS_REPO_REF !== '') return env.DOCS_REPO_REF;
  const { stdout } = await runGit('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
  return stdout.trim();
}
