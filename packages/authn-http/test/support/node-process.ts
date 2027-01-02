import { execFile } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const run = promisify(execFile);

/** The Node options of a process that loads TypeScript files; without them it reads the built `lib/`. */
export const TYPESCRIPT = ['--no-warnings', '--experimental-specifier-resolution=node', '--loader=ts-node/esm'];

/** Shorter than the mocha limit of every caller, which would end the test without the output of a process that hangs. */
const LIMIT = 100_000;

/** Runs Node in a process of its own, without the loaders of this one: what it printed, and its last line read as JSON. */
export async function runNode<T>(args: readonly string[]): Promise<{ result: T; output: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, TS_NODE_PROJECT: join(PKG_ROOT, 'tsconfig.json') };
  delete env.NODE_OPTIONS;
  const { stdout, stderr } = await run(process.execPath, args, { cwd: PKG_ROOT, env, timeout: LIMIT, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 }).catch((err: ExecFileException) => {
    // The message of `err` holds stderr only, and a boot logs to stdout.
    throw new Error(`the process ${err.killed ? `was stopped after ${LIMIT} ms` : `ended with ${err.code}`}:\n${err.stdout}${err.stderr}`);
  });
  const output = stdout + stderr;
  try {
    return { result: JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '') as T, output };
  } catch {
    throw new Error(`the last line of the process is not JSON:\n${output}`);
  }
}
