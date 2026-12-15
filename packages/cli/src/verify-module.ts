/**
 * The part of `@spinajs/authz-verify` the commands call. Typed here rather than imported: that package depends on
 * `@spinajs/authz`, which depends on this CLI, so a project reference would be circular.
 */
export interface VerifyModule {
  verifyAssertions(ir: unknown, set: { readonly assertions: readonly unknown[] }, options: { k: number; requireSolver: boolean }): Promise<VerifyResult[]>;
  formatResults(results: readonly VerifyResult[], format: 'text' | 'json' | 'github'): string[];
  summarize(results: readonly VerifyResult[]): { error: number; warning: number; info: number };
  permissionDiff(base: unknown, head: unknown, options: { k?: number }): Promise<{ rows: VerifyDiffRow[]; note?: string }>;
  describeWidening(row: VerifyDiffRow): string;
  releaseSolver(): Promise<void>;
}

/** The `authz:verify --fail-on` choices. */
export type VerifyFailOn = 'warning' | 'error' | 'bounded';

/** What `authz:verify` reads of one assertion's result: the verdict decides `--fail-on bounded`. */
export interface VerifyResult {
  readonly verdict: { readonly result: 'holds' | 'violated' | 'unknown'; readonly engine: 'exact' | 'bounded' };
  readonly diagnostics: readonly { readonly code: string }[];
}

export interface VerifyDiffRow {
  holder: string;
  permission: string;
  before: 'never' | 'conditional' | 'always';
  after: 'never' | 'conditional' | 'always';
  widening: boolean;
  code?: string;
  engine?: 'exact' | 'bounded';
  bound?: number;
  /** The package's structured scenario; the CLI only hands the row back to `describeWidening`. */
  counterexample?: unknown;
}

// A variable specifier: tsc must not resolve a package no project reference names.
const VERIFY_MODULE = '@spinajs/authz-verify';

/** The import itself; a missing package rejects with `ERR_MODULE_NOT_FOUND`. */
export const importVerifyModule = (): Promise<VerifyModule> => import(VERIFY_MODULE) as Promise<VerifyModule>;

/** `undefined` when the optional peer is not installed; any other import failure is thrown. */
export function loadVerifyModule(): Promise<VerifyModule | undefined> {
  return importVerifyModule().catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ERR_MODULE_NOT_FOUND') return undefined;
    throw err;
  });
}

/** Whether the run sets exit code 1. Exported for the tests: the command cannot run without z3-solver here, so the AZV090 path is fed by hand. */
export function failsRun(failOn: VerifyFailOn, results: readonly VerifyResult[], s: { readonly error: number; readonly warning: number }): boolean {
  // Under --fail-on bounded only an exact proof passes: a bounded holds and an undecided verdict both fail.
  const unproven = results.some((r) => r.verdict.result === 'unknown' || (r.verdict.result === 'holds' && r.verdict.engine === 'bounded'));
  return s.error > 0 || (failOn === 'warning' && s.warning > 0) || (failOn === 'bounded' && unproven);
}
