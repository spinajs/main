import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { InvalidArgumentError } from 'commander';
import { CliCommand, Command, Option } from '../index.js';

interface AssertionSet {
  readonly assertions: readonly unknown[];
}

/**
 * The part of `@spinajs/authz-verify` this command calls. Typed here rather than imported: that package depends on
 * `@spinajs/authz`, which depends on this CLI, so a project reference would be circular.
 */
interface VerifyResult {
  readonly verdict: { readonly result: 'holds' | 'violated' | 'unknown'; readonly engine: 'exact' | 'bounded' };
  readonly diagnostics: readonly { readonly code: string }[];
}

interface VerifyModule {
  verifyAssertions(ir: unknown, set: AssertionSet, options: { k: number; requireSolver: boolean }): Promise<VerifyResult[]>;
  formatResults(results: VerifyResult[], format: 'text' | 'json' | 'github'): string[];
  summarize(results: VerifyResult[]): { error: number; warning: number; info: number };
  releaseSolver(): Promise<void>;
}

const VERIFY_MODULE = '@spinajs/authz-verify';

interface AuthzVerifyOptions {
  ir: string;
  assertions: string;
  format: 'text' | 'json' | 'github';
  bound: number;
  requireSolver?: boolean;
  failOn: 'warning' | 'error' | 'bounded';
}

const isAssertionSet = (v: unknown): v is AssertionSet => typeof v === 'object' && v !== null && Array.isArray((v as { assertions?: unknown }).assertions);

/** Cost grows between k² and k³: 64 took about 19 s and 674 MB on a two-type policy, 128 took 78 s and 1.7 GB; past 2^32 - 1 the engine throws a RangeError. */
const MAX_BOUND = 64;

/** Below one object per type the bounded engine has no resource to search and crashes; digits only, so `2abc` and `1e1` fail too. */
function parseBound(value: string): number {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > MAX_BOUND) throw new InvalidArgumentError(`The bound must be a whole number from 1 to ${MAX_BOUND}.`);
  return Number(value);
}

/** Whether the run sets exit code 1. Exported for the tests: the command cannot run without z3-solver here, so the AZV090 path is fed by hand. */
export function failsRun(failOn: AuthzVerifyOptions['failOn'], results: readonly VerifyResult[], s: { readonly error: number; readonly warning: number }): boolean {
  // Under --fail-on bounded only an exact proof passes: a bounded holds and an undecided verdict both fail.
  const unproven = results.some((r) => r.verdict.result === 'unknown' || (r.verdict.result === 'holds' && r.verdict.engine === 'bounded'));
  return s.error > 0 || (failOn === 'warning' && s.warning > 0) || (failOn === 'bounded' && unproven);
}

@Command('authz:verify', 'Checks the authorization assertions of an app against its policy IR')
@Option('--ir <path>', false, 'canonical policy IR (JSON)', 'authz.ir.json')
@Option('-a, --assertions <path>', false, 'module whose default export is defineAssertions(...)', 'authz.assertions.js')
@Option({ flags: '-f, --format <format>', description: 'output format', defaultValue: 'text', choices: ['text', 'json', 'github'] })
@Option('-k, --bound <k>', false, `objects per type for the bounded engine, 1 to ${MAX_BOUND}`, 3, parseBound)
@Option('--require-solver', false, 'report a missing z3-solver (AZV090) as an error')
@Option({ flags: '--fail-on <severity>', description: 'severity that sets a non-zero exit code (bounded: errors and every assertion that is not proven exactly)', defaultValue: 'error', choices: ['warning', 'error', 'bounded'] })
export class AuthzVerifyCommand extends CliCommand {
  public async execute(options: AuthzVerifyOptions): Promise<void> {
    // Loaded lazily: @spinajs/authz-verify (and its optional z3-solver) is a development tool and an optional peer.
    const verify = await (import(VERIFY_MODULE) as Promise<VerifyModule>).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ERR_MODULE_NOT_FOUND') throw new Error('install @spinajs/authz-verify to use authz:verify', { cause: err });
      throw err;
    });
    const ir: unknown = JSON.parse(await readFile(resolve(process.cwd(), options.ir), 'utf8'));
    const loaded = (await import(pathToFileURL(resolve(process.cwd(), options.assertions)).href)) as { default?: unknown };
    if (!isAssertionSet(loaded.default)) throw new Error(`${options.assertions} must export defineAssertions(...) as its default export`);
    try {
      const results = await verify.verifyAssertions(ir, loaded.default, { k: options.bound, requireSolver: options.requireSolver === true });
      for (const line of verify.formatResults(results, options.format)) this.Print(line);
      if (failsRun(options.failOn, results, verify.summarize(results))) process.exitCode = 1;
    } finally {
      await verify.releaseSolver();
    }
  }

  // Machine-readable output must not go through the logger's layout.
  protected Print(line: string): void {
    process.stdout.write(`${line}\n`);
  }
}
