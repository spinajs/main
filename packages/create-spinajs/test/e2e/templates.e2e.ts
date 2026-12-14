import 'mocha';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkTarballs, readWorkspace, selectedCases, spinajsClosure, tarballName, workspacePackage } from './support.js';
import type { AppPackageJson } from '../../src/package-json.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BIN = join(PACKAGE_ROOT, 'lib', 'cli.js');
const ENV = { ...process.env, SPINAJS_USAGE_DISABLED: '1' };

// spawnSync blocks the event loop, so mocha's timeout cannot stop a hung step: each step carries its own limit.
const STEP_TIMEOUT = 20 * 60_000;

const quote = (arg: string) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

// npm is a .cmd shim on Windows, so every command goes through a shell as one string.
function sh(cwd: string, command: string, ...args: string[]): void {
  const line = [command, ...args].map(quote).join(' ');
  const run = spawnSync(line, { cwd, env: ENV, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: STEP_TIMEOUT });
  if (run.status !== 0) {
    const reason = run.error ? `${String(run.status)} (${run.error.message})` : String(run.status);
    throw new Error(`${line} failed in ${cwd} with ${reason}:\n${run.stdout}\n${run.stderr}`);
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const address = server.address();
      if (address === null || typeof address === 'string') return reject(new Error(`no TCP port to listen on: ${String(address)}`));
      server.close(() => resolve(address.port));
    });
  });

async function bootsInRequireMode(app: string): Promise<void> {
  const port = await freePort();
  const child = spawn(process.execPath, ['lib/index.js'], { cwd: app, env: { ...ENV, PORT: String(port), SPINAJS_MANIFEST_MODE: 'require' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const deadline = Date.now() + 60_000;
  try {
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the app exited with ${child.exitCode}:\n${output}`);
      const healthy = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) }).then((res) => res.status === 200, () => false);
      if (healthy) return;
      if (Date.now() > deadline) throw new Error(`GET /health gave no 200 within 60 s:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } finally {
    if (child.exitCode === null) {
      // an exiting process still holds files under the app, which the cleanup in after() then cannot remove on Windows
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
}

describe('generated templates', function () {
  this.timeout(60 * 60 * 1000);

  const workspace = readWorkspace(join(PACKAGE_ROOT, '..'));
  let work: string | undefined;
  const workDir = (): string => {
    if (work === undefined) throw new Error('before() did not create the work directory');
    return work;
  };

  before(() => {
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing: run npm run build at the repo root first`);
    work = mkdtempSync(join(tmpdir(), 'create-spinajs-e2e-'));
    mkdirSync(join(work, 'tarballs'));
  });

  after(() => {
    if (work !== undefined && process.env.CREATE_SPINAJS_KEEP !== '1') rmSync(work, { recursive: true, force: true });
  });

  for (const { template, db } of selectedCases(process.env.CREATE_SPINAJS_CASES)) {
    it(`${template} with --db ${db}: build, doctor, test, migrate and a boot in require mode`, async () => {
      const root = workDir();
      const tarballs = join(root, 'tarballs');
      const app = join(root, `${template}-${db}`);
      sh(root, process.execPath, BIN, app, '--template', template, '--db', db, '--pm', 'npm', '--no-install', '--no-git', '--yes');

      const file = join(app, 'package.json');
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as AppPackageJson;
      const closure = spinajsClosure([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)], workspace);
      const unpacked = closure.filter((name) => !existsSync(join(tarballs, tarballName(name, workspacePackage(name, workspace).version))));
      if (unpacked.length > 0) sh(root, 'npm', 'pack', ...unpacked.map((name) => workspacePackage(name, workspace).dir), '--pack-destination', tarballs, '--ignore-scripts', '--silent');
      writeFileSync(file, `${JSON.stringify(linkTarballs(pkg, closure, tarballs, workspace), null, 2)}\n`);

      sh(app, 'npm', 'install', '--no-audit', '--no-fund');
      sh(app, 'npm', 'run', 'build');
      sh(app, 'npm', 'run', 'doctor');
      // before the tests: their migrateTestDatabase() would already have migrated the .env database of postgres and mysql
      if (db !== 'none') sh(app, 'npm', 'run', 'migrate');
      sh(app, 'npm', 'test');
      // PostgreSQL and MySQL suites run on the app's own database: a second run proves they create the rows they need.
      if (db === 'postgres' || db === 'mysql') sh(app, 'npm', 'test');
      await bootsInRequireMode(app);
    });
  }
});
