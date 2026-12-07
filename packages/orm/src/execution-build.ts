// Compiling a builder is synchronous, so one module-level flag covers a whole compile pass, its sub-selects included.
let executing = false;

/**
 * A driver wraps the compile of a statement it is about to run in this; `IQueryJoin.executing` reports it. A compiler
 * that writes a select into a schema object (a view body, a table-clone filter, an event action) passes `false`.
 */
export function asExecutionBuild<T>(compile: () => T, execution = true): T {
  const outer = executing;
  executing = execution;
  try {
    return compile();
  } finally {
    executing = outer;
  }
}

export function isExecutionBuild(): boolean {
  return executing;
}
