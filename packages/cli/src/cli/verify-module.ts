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
