import { expect } from 'chai';
import 'mocha';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('./fixtures/watch-timer-process.ts', import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const EXIT_AFTER_ARMED_MS = 10_000;
const BOOT_LIMIT_MS = 90_000;

interface ChildEnd {
  code: number | null;
  stdout: string;
  stderr: string;
  /** From the "armed" line to the exit; undefined when the child never printed it. */
  exitAfterArmedMs: number | undefined;
  killed: boolean;
}

function runChild(): Promise<ChildEnd> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-specifier-resolution=node', '--loader=ts-node/esm', FIXTURE], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.json', NODE_DISABLE_COMPILE_CACHE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let armedAt: number | undefined;
    let killed = false;
    let killTimer: NodeJS.Timeout | undefined;
    // ts-node compiles the fixture on every start; this bounds a child that never gets as far as "armed"
    const bootTimer = setTimeout(() => {
      killed = true;
      child.kill();
    }, BOOT_LIMIT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (armedAt === undefined && stdout.includes('armed')) {
        armedAt = Date.now();
        clearTimeout(bootTimer);
        killTimer = setTimeout(() => {
          killed = true;
          child.kill();
        }, EXIT_AFTER_ARMED_MS);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(bootTimer);
      clearTimeout(killTimer);
      resolve({ code, stdout, stderr, exitAfterArmedMs: armedAt === undefined ? undefined : Date.now() - armedAt, killed });
    });
  });
}

describe('the watch timer of the db configuration source', function () {
  this.timeout(120_000);

  it('does not keep a process alive that ends without disposing DI', async () => {
    const end = await runChild();

    expect(end.stdout, end.stderr).to.contain('armed');
    expect(end.killed, `still running ${EXIT_AFTER_ARMED_MS} ms after the timer was armed`).to.eq(false);
    expect(end.code, end.stderr).to.eq(0);
  });
});
