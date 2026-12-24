import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const siteDir = fileURLToPath(new URL('../../', import.meta.url));
const designDir = fileURLToPath(new URL('../fixtures/design/', import.meta.url));
const astroBin = join(dirname(createRequire(import.meta.url).resolve('astro/package.json')), 'bin', 'astro.mjs');

export interface SiteFixture {
  root: string;
  repoRoot: string;
  outDir: string;
}

export interface BuildResult {
  code: number | null;
  output: string;
}

export async function createFixture(tracked: Record<string, string>, untracked: Record<string, string> = {}, dir?: string): Promise<SiteFixture> {
  const root = dir ?? (await mkdtemp(join(tmpdir(), 'ds-site-build-')));
  const repoRoot = join(root, 'repo');
  for (const [path, content] of Object.entries({ ...tracked, ...untracked })) {
    await mkdir(dirname(join(repoRoot, path)), { recursive: true });
    await writeFile(join(repoRoot, path), content);
  }
  await run('git', ['init', '-q'], { cwd: repoRoot });
  await run('git', ['add', '--', ...Object.keys(tracked)], { cwd: repoRoot });
  return { root, repoRoot, outDir: join(root, 'dist') };
}

export async function readDesignTree(): Promise<Record<string, string>> {
  const entries = await readdir(designDir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.map(async (file) => [relative(designDir, file).split('\\').join('/'), await readFile(file, 'utf8')] as const)));
}

export function fixtureEnv(fixture: SiteFixture): Record<string, string> {
  return {
    DOCS_REPO_ROOT: fixture.repoRoot,
    DOCS_OUT_DIR: fixture.outDir,
    DOCS_ASTRO_CACHE_DIR: join(fixture.root, 'astro-cache'),
    DOCS_MERMAID_CACHE_DIR: join(fixture.root, 'mermaid-cache'),
    DOCS_SITE_ORIGIN: 'https://docs.test',
    DOCS_REPO_REF: 'fixture-ref',
    DOCS_EDIT_BRANCH: 'main',
    DOCS_MERMAID: 'source',
    ASTRO_TELEMETRY_DISABLED: '1',
  };
}

export function buildSite(fixture: SiteFixture, env: Record<string, string> = {}, args: readonly string[] = []): Promise<BuildResult> {
  return new Promise((resolveBuild, reject) => {
    const child = spawn(process.execPath, [astroBin, 'build', ...args], {
      cwd: siteDir,
      env: { ...process.env, ...fixtureEnv(fixture), ...env },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolveBuild({ code, output });
    });
  });
}

export function readDist(fixture: SiteFixture, path: string): Promise<string> {
  return readFile(join(fixture.outDir, path), 'utf8');
}

export async function listDist(fixture: SiteFixture): Promise<string[]> {
  const entries = await readdir(fixture.outDir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(fixture.outDir.length + 1).split('\\').join('/'));
}

export async function removeFixture(fixture: SiteFixture): Promise<void> {
  await rm(fixture.root, { recursive: true, force: true });
}
