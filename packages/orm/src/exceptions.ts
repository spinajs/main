import { ConcurrencyConflict, Exception, InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import type { IDriverOptions } from './interfaces.js';

/**
 * An error of the ORM or of a statement it ran; `driver`, `query` and `bindings` name the statement, `inner` is the cause.
 */
export class OrmException extends Exception {
  constructor(message?: string, public driver?: Partial<IDriverOptions>, public query?: string, public bindings? : any, public inner?: Error | unknown) {
    super(message, inner);

    // Keep connection details and SQL out of serialized error bodies (e.g. the http error handler spreads own enumerable props).
    for (const key of ['driver', 'query', 'bindings', 'inner'] as const) {
      Object.defineProperty(this, key, { value: this[key], enumerable: false, writable: true, configurable: true });
    }

    if (this.driver) {
      this.message = `Error during execution statement on connection ${this.driver.Name} at ${this.driver.User}@${this.driver.Host}, inner exception: ${this.inner ?? 'none'}, message: ${message}`;
    }
  }
}

/**
 * The database ended the transaction on its own (a MySQL deadlock, a PostgreSQL transaction aborted by an earlier error):
 * the statements issued through it from then on, and its commit, are refused. Retry the whole transaction; `inner` is what ended it.
 */
export class TransactionAborted extends OrmException {
  constructor(message: string, inner?: unknown) {
    super(message, undefined, undefined, undefined, inner);
  }
}

/**
 * A write was sent and the server's answer never came (a lost connection, a client-side timeout): the server may have run it, so the
 * driver does not send it again. Check whether the write happened before you repeat it. `inner` is what ended the wait.
 */
export class WriteOutcomeUnknown extends OrmException {
  constructor(driver: Partial<IDriverOptions>, query: string, bindings: unknown, inner: unknown) {
    super('the server did not answer the write, it may have been applied', driver, query, bindings, inner);
  }
}

/**
 * Exception thrown when functionality is not supported
 */
export class OrmNotFoundException extends OrmException {}

/**
 * Exception thrown when insert / update / delete affected no rows
 * eg. delete of an already deleted model
 */
export class NoRowsAffected extends OrmException {
  constructor(message = 'No rows affected by the query') {
    super(message);
  }
}

/** What a driver could tell about the constraint a statement broke. */
export interface IConstraintViolationInfo {
  table?: string;
  constraint?: string;
  columns?: string[];
}

export type ConstraintKind = 'not_null' | 'check' | 'foreign_key' | 'other';

/**
 * A statement broke a primary key or unique constraint. Thrown by every driver; the native
 * error is `inner` and its message is this one.
 */
export class UniqueViolation extends ResourceDuplicated {
  public table?: string;
  public constraint?: string;
  public columns?: string[];

  constructor(message: string, info: IConstraintViolationInfo = {}, inner?: unknown) {
    super(message, inner);

    this.table = info.table;
    this.constraint = info.constraint;
    this.columns = info.columns;
  }
}

/** A statement broke a NOT NULL, CHECK or FOREIGN KEY constraint. */
export class ConstraintViolation extends OrmException {
  public table?: string;
  public constraint?: string;
  public columns?: string[];

  constructor(message: string, public kind: ConstraintKind, info: IConstraintViolationInfo = {}, driver?: Partial<IDriverOptions>, query?: string, bindings?: unknown, inner?: unknown) {
    super(message, driver, query, bindings, inner);

    this.table = info.table;
    this.constraint = info.constraint;
    this.columns = info.columns;
  }
}

/**
 * The database refused a value of the statement: SQLSTATE class 22 (out of range, invalid text representation, invalid
 * encoding) or the driver's equivalent. The native error is `inner`; its message is not repeated, because it quotes the
 * refused value and errors reach logs and spans.
 */
export class DataException extends OrmException {
  constructor(message: string, driver?: Partial<IDriverOptions>, query?: string, bindings?: unknown, inner?: unknown) {
    super(message, driver, query, bindings, inner);
    this.message = message;
  }
}

/**
 * A statement waited longer for a lock than the engine or `Transactions.limitLockWait()` allows.
 * PostgreSQL ends the transaction with it; MySQL and SQL Server undo the statement only, by default.
 */
export class LockTimeout extends OrmException {}

/** A model or connection was used before an Orm created its connections. */
export class OrmNotResolved extends OrmException {}

export class OrmConnectionMissing extends OrmException {
  constructor(message: string, public readonly connection: string) {
    super(message);
  }
}

/** A statement reached a connection that `Orm.removeConnection()` took away. */
export class OrmConnectionRemoved extends OrmException {
  constructor(message: string, public readonly connection: string) {
    super(message);
  }
}

/** `Orm.addConnection()` would pass `maxOpen`, and no connection added at run time is idle. */
export class RuntimeConnectionLimit extends OrmException {}

export class NotAnOrmDriver extends OrmException {}

export class TransactionRequired extends OrmException {}

export interface IPendingMigration {
  name: string;
  connection: string;
}

export function pendingMigrationsMessage(pending: IPendingMigration[], failed: IPendingMigration[]): string {
  const parts: string[] = [];

  if (pending.length > 0) {
    const byConnection = new Map<string, string[]>();

    for (const p of pending) {
      byConnection.set(p.connection, [...(byConnection.get(p.connection) ?? []), p.name]);
    }

    const list = [...byConnection].map(([connection, names], i) => `${names.length}${i === 0 ? ' pending migration(s)' : ''} on connection ${connection} (${names.join(', ')})`);

    parts.push(`Database is not migrated: ${list.join('; ')}. The application never migrates on its own: run "npx spinajs migrate-up" (add --env <env> when the application runs with one), then start it again.`);
  }

  for (const f of failed) {
    parts.push(`Migration ${f.name} on connection ${f.connection} FAILED in an earlier run and blocks migrate-up: inspect it with "npx spinajs migrate-status", then record what happened with "npx spinajs migrate-resolve --name ${f.name} --applied" (or --rolled-back).`);
  }

  return parts.join(' ');
}

/** The database is behind the code. Thrown by the boot guard before the application serves anything. */
export class PendingMigrationsException extends OrmException {
  // no driver is passed on: OrmException would rewrite the message around it
  constructor(
    public readonly pending: IPendingMigration[],
    public readonly failed: IPendingMigration[],
  ) {
    super(pendingMigrationsMessage(pending, failed));
  }
}

export class ConnectionMismatch extends OrmException {
  /**
   * @param expected - the connection `table` is on
   * @param actual - the connection of the driver that was given
   */
  constructor(message: string, public readonly table: string, public readonly expected: string, public readonly actual: string) {
    super(message);
  }
}

/** Two query extensions, or an extension and the builder itself, or a model extension and the model, define the same method name. */
export class ExtensionMethodCollision extends InvalidOperation {}

/** The driver has no cursor and the query cannot be paged by keyset in its place. */
export class StreamNotSupported extends InvalidOperation {}

/** A page cursor that does not decode or was made for another order. Cursors are spec-checked, not signed. */
export class InvalidCursor extends InvalidArgument {}

/** A versioned row changed or vanished after the model was read: its `@Version` column no longer holds the model's version. */
export class OptimisticLockError extends ConcurrencyConflict {
  public static problemFields = ['model', 'key', 'expectedVersion'];

  constructor(
    public model: string,
    public key: unknown,
    public expectedVersion: number | null,
  ) {
    super(`${model} ${Array.isArray(key) ? key.join(',') : String(key)} was changed or deleted since it was read (expected version ${String(expectedVersion)})`);
  }
}

/** A captured write reaches more rows than `db.WriteCapture.MaxRows` allows. */
export class WriteCaptureLimitExceeded extends InvalidOperation {}

/** A model write of a table `db.WriteCapture.Required` lists that no `WriteObserver` took. */
export class WriteCaptureRequired extends InvalidOperation {}
