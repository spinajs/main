import { join, resolve } from 'node:path';

export interface SiteSettings {
  repoRoot: string;
  docsDir: string;
  outDir: string | undefined;
  astroCacheDir: string | undefined;
  siteOrigin: string;
  repoUrl: string;
  editBranch: string | undefined;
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
  };
}
