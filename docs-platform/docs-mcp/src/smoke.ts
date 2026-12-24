import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { readFrameworkVersion } from '@docs-platform/model/framework-version';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { checkPackResult, parsePackJson } from './pack-check.ts';
import { stagePackage } from './stage.ts';

const run = promisify(execFile);
const onWindows = process.platform === 'win32';

async function npm(args: string[], cwd: string): Promise<string> {
  // npm is a .cmd shim on Windows; it needs a shell there, and a shell takes one quoted command line.
  const { stdout } = onWindows
    ? await run(`npm ${args.map((arg) => `"${arg}"`).join(' ')}`, [], { cwd, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    : await run('npm', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export interface SmokeTarget {
  label: string;
  command: string;
  args: string[];
}

export function smokeTargets(projectDir: string, tarball: string): SmokeTarget[] {
  const bin = join(projectDir, 'node_modules', '@spinajs', 'docs-mcp', 'bin', 'spinajs-docs-mcp.mjs');
  // npm exec takes an absolute Windows path as the command to run, not as a package, so name the tarball with --package.
  const npxArgs = ['npx', '-y', '--package', tarball, 'spinajs-docs-mcp'];
  const npx = onWindows ? { command: 'cmd', args: ['/c', ...npxArgs] } : { command: 'npx', args: npxArgs.slice(1) };
  return [
    { label: 'installed bin', command: process.execPath, args: [bin] },
    { label: 'npx', ...npx },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textOf(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result['content'])) return '';
  const blocks: unknown[] = result['content'];
  return blocks.map((block) => (isRecord(block) && typeof block['text'] === 'string' ? block['text'] : '')).join('\n');
}

const isError = (result: unknown): boolean => isRecord(result) && result['isError'] === true;

export async function smokeServer(target: SmokeTarget, cwd: string, expected: { version: string; commit: string }): Promise<string[]> {
  const problems: string[] = [];
  const fail = (message: string): void => {
    problems.push(`${target.label}: ${message}`);
  };
  const transport = new StdioClientTransport({ command: target.command, args: target.args, cwd, stderr: 'inherit' });
  const client = new Client({ name: 'docs-mcp-smoke', version: '1.0.0' });
  try {
    await client.connect(transport);
  } catch (error) {
    fail(`no MCP connection: ${error instanceof Error ? error.message : String(error)}`);
    return problems;
  }
  try {
    const version = client.getServerVersion()?.version;
    if (version !== `${expected.version}+${expected.commit.slice(0, 12)}`) fail(`server version ${String(version)}`);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort().join(',');
    if (names !== 'execute,get_page,get_section,list_packages,search_docs') fail(`tools ${names}`);
    const packages = await client.callTool({ name: 'list_packages', arguments: {} });
    if (isError(packages) || !textOf(packages).includes('di')) fail('list_packages');
    const search = await client.callTool({ name: 'search_docs', arguments: { query: 'register a service', limit: 3 } });
    if (!textOf(search).includes(`GitHub: https://github.com/spinajs/main/blob/${expected.commit}/docs/`)) fail('search_docs citation');
    const executed = await client.callTool({ name: 'execute', arguments: { code: 'return (await docs.packages()).length;' } });
    if (isError(executed)) fail(`execute: ${textOf(executed)}`);
  } finally {
    await client.close();
  }
  return problems;
}

export async function runPackSmoke(input: { workspaceDir: string; repoRoot: string; keep: boolean }): Promise<string[]> {
  const version = await readFrameworkVersion(input.repoRoot);
  const { stdout: head } = await run('git', ['rev-parse', 'HEAD'], { cwd: input.repoRoot, encoding: 'utf8' });
  const commit = head.trim();
  const sandbox = await mkdtemp(join(tmpdir(), 'docs-mcp-smoke-'));
  try {
    const stageDir = join(sandbox, 'stage');
    await stagePackage({ workspaceDir: input.workspaceDir, repoRoot: input.repoRoot, outDir: stageDir, version });
    const pack = parsePackJson(await npm(['pack', '--json', '--pack-destination', sandbox], stageDir));
    const problems = checkPackResult(pack);
    const tarball = join(sandbox, pack.filename);

    const app = join(sandbox, 'app');
    await mkdir(app, { recursive: true });
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'docs-mcp-smoke-app', private: true }));
    await npm(['install', '--no-audit', '--no-fund', tarball], app);
    // Written after the install, which would prune a package the manifest does not list.
    await mkdir(join(app, 'node_modules', '@spinajs', 'di'), { recursive: true });
    await writeFile(join(app, 'node_modules', '@spinajs', 'di', 'package.json'), JSON.stringify({ name: '@spinajs/di', version }));

    for (const target of smokeTargets(app, tarball)) problems.push(...(await smokeServer(target, app, { version, commit })));
    process.stderr.write(`smoke: ${pack.filename} ${String(pack.size)} bytes packed, ${String(pack.unpackedSize)} unpacked, ${String(pack.files.length)} files\n`);
    return problems;
  } finally {
    if (!input.keep) await rm(sandbox, { recursive: true, force: true });
  }
}
