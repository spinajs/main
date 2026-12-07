import type { Constructor } from '@spinajs/di';

import type { DeleteQueryBuilder, InsertQueryBuilder, UpdateQueryBuilder } from '../builders.js';
import type { OrmDriver } from '../driver.js';
import type { ModelBase } from '../model.js';

/** A write the capture reads; its `kind` narrows `query`. */
export type WriteStatement =
  | { readonly kind: 'insert'; readonly query: InsertQueryBuilder; readonly model: Constructor<ModelBase> }
  | { readonly kind: 'update'; readonly query: UpdateQueryBuilder<unknown>; readonly model: Constructor<ModelBase> }
  | { readonly kind: 'delete'; readonly query: DeleteQueryBuilder<unknown>; readonly model: Constructor<ModelBase> };

export type CaptureKind = WriteStatement['kind'];
export type CapturedRow = Readonly<Record<string, unknown>>;

export interface CaptureInterest {
  /** `'*'` reads the whole row. The primary key is always read. */
  readonly columns: readonly string[] | '*';
  /** Asks for one transaction around the statement and every observer. */
  readonly transactional: boolean;
  /**
   * Columns a history-keeping observer reads but does not keep the values of (excluded or masked); `[]` when it keeps
   * every column of the interest. Absent, the observer makes no claim about which columns it records, and a package
   * that refuses unrecorded writes counts it as recording none. The capture ignores it.
   */
  readonly unrecorded?: readonly string[];
}

export interface RowChange {
  readonly id: string;
  /** Undefined: the row did not exist before the statement. */
  readonly before: CapturedRow | undefined;
  /** Undefined: the row is gone after the statement. */
  readonly after: CapturedRow | undefined;
}

export type CapturedWrite = WriteStatement & {
  readonly driver: OrmDriver;
  /** Every row the statement reached, projected to the observer's columns, unchanged rows included. */
  readonly rows: readonly RowChange[];
  /** An insert whose keys the driver did not report; `rows` is then empty. */
  readonly unknownKeys: boolean;
  /** Rows the statement reached or wrote whose primary key value has no text, so they are missing from `rows`. */
  readonly keylessRows: number;
};

/**
 * Registered with `@Injectable(WriteObserver)` it is asked about every model write; registered with
 * `@Injectable(WriteObserver, { when })` it is built and asked only for the `WriteStatement`s `when` accepts.
 */
export abstract class WriteObserver {
  /**
   * True for an observer that keeps a durable history of the rows it takes, so a package that refuses unrecorded writes
   * can find one. Such an observer's interest() may be asked more than once for a statement and sets `unrecorded`;
   * its `columns` minus its `unrecorded` are the columns it records. Outside a transaction the capture asks it before any beforeQueryExecution
   * hook runs, so a history registered in such a hook comes too late for that statement.
   */
  readonly keepsHistory?: boolean;

  /** Synchronous; undefined when the statement does not concern this observer. */
  abstract interest(statement: WriteStatement): CaptureInterest | undefined;
  /** Before any capture read, inside the transaction; throwing aborts the statement. */
  prepare?(statement: WriteStatement): void | Promise<void>;
  abstract observe(write: CapturedWrite): Promise<void>;
}

/** Runs the key select of an update or delete; authz-orm registers one that runs it as SYSTEM. */
export abstract class CaptureReadScope {
  abstract run<T>(fn: () => Promise<T>): Promise<T>;
}
