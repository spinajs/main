import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';

/** What `driver.schema().dropSchema()` checks and leaves behind; the caller writes the texts. */
export interface ISchemaDrop {
  /** The comment the schema must still carry once its relations are locked; any other refuses the drop. */
  readonly comment: string;

  /** The comment of the empty schema left under the dropped one's name. */
  readonly tombstone: string;

  /** What a statement on a relation the dropped schema held fails with. */
  readonly refusal: string;

  /** The most the drop waits for the locks on the schema's relations before it answers `busy`. */
  readonly lockTimeoutMs: number;
}

/**
 * On `blocked` and `busy` nothing was dropped; `dependents` describe the objects outside the schema that depend on it,
 * and `hint` says where this database shows the work that holds the schema.
 */
export type SchemaDropResult = { readonly status: 'dropped' } | { readonly status: 'busy'; readonly hint?: string } | { readonly status: 'blocked'; readonly dependents: readonly string[] };

/**
 * Creates, reads the comment of, and drops whole schemas of one connection: the executor of the schema builders
 * (`createSchema()`, `dropSchema()`, `schemaComment()`, `schemaCommentStatement()`, `schemaNameRefusal()`), which
 * resolve it from the driver's container with `[driver]`. No driver registers one by default; a driver whose database
 * has schemas registers its class over this token, and the builders refuse the operations without one.
 */
@NewInstance()
export abstract class SchemaOperations {
  constructor(protected driver: OrmDriver) {}

  /** The comment of `schema`; null: it has none; undefined: it does not exist. */
  public abstract comment(schema: string): Promise<string | null | undefined>;

  /** Creates `schema`, with `comment` in the same transaction when given, so no reader sees it without the comment; refused when it exists. */
  public abstract create(schema: string, comment: string | undefined): Promise<void>;

  /** The statement that gives `schema` the comment `comment`, for an operator to run by hand. */
  public abstract commentStatement(schema: string, comment: string): string;

  /** Why `schema` cannot be a schema of its own on this database (a system schema, or a name it cannot take); undefined when it can. */
  public abstract nameRefusal(schema: string): string | undefined;

  /**
   * In one transaction: locks the relations of `schema`, checks it still carries `drop.comment`, answers `blocked` when
   * an object outside it depends on it, drops it, and leaves an empty schema of that name in which every relation it
   * held fails with `drop.refusal`. Call it outside a transaction: inside one it runs as a savepoint, and its lock
   * timeout stays for the rest of the caller's transaction.
   */
  public abstract drop(schema: string, drop: ISchemaDrop): Promise<SchemaDropResult>;
}
