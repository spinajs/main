import type { OrmDriver } from '../driver.js';

export interface ExecutedStatement {
  sql: string;
  bindings: unknown[];
  durationMs: number;
  /** The driver that ran the statement; a model select may have run on a read replica. */
  driver: OrmDriver;
  traceId?: string;
  spanId?: string;
  /** The compile emitted caller-written SQL (a `RawQuery`, a `sql` fragment); see `trackRawSql`. */
  rawSql: boolean;
}

let recording = false;

/** Off until `SlowQueryMiddleware` finds `db.Explain.Enabled`, so a statement costs one boolean check and keeps no bindings. */
export function setStatementRecording(on: boolean): void {
  recording = on;
}

export function statementRecording(): boolean {
  return recording;
}
