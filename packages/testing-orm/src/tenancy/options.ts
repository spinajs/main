import { InvalidArgument } from '@spinajs/exceptions';
import { ModelBase, extractModelDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, Orm, OrmDriver } from '@spinajs/orm';

export const ISOLATION_READ_KINDS = ['select-by-key', 'select-in', 'select-or', 'first', 'count', 'populate', 'populate-nested', 'where-exist', 'join', 'model-less-select'] as const;

export const ISOLATION_WRITE_KINDS = ['update', 'update-or', 'delete', 'insert', 'insert-foreign-tenant', 'upsert', 'model-less-update', 'model-less-delete', 'update-tenant', 'model-less-update-tenant'] as const;

export const ISOLATION_OPERATION_KINDS = [...ISOLATION_READ_KINDS, ...ISOLATION_WRITE_KINDS] as const;

export type IsolationReadKind = (typeof ISOLATION_READ_KINDS)[number];

export type IsolationWriteKind = (typeof ISOLATION_WRITE_KINDS)[number];

export type IsolationOperationKind = IsolationReadKind | IsolationWriteKind;

export interface IsolatedModel {
  /** A model class (`ModelBase` subclass). `tenantModels()` of `@spinajs/tenancy-orm` returns entries of this shape. */
  readonly model: object;
  readonly table: string;
  /** The tenant column of `table`. */
  readonly column: string;
}

export interface TenantIsolationOptions {
  readonly orm: Orm;
  /** Two distinct tenant ids; A runs the operations, B is the one whose rows must not be read or changed. */
  readonly tenants: readonly [string, string];
  /** In an order where a model's belongs-to targets come first; reset deletes in the reverse order. */
  readonly models: readonly IsolatedModel[];
  /** Writes `size` (0 to 3) "units" of rows for `tenant`, called inside runInTenant(tenant). */
  rows(tenant: string, size: number): Promise<void>;
  /** Default: every kind. */
  readonly operations?: readonly IsolationOperationKind[];
  /** Wraps each operation, e.g. to run it as a database role under row level security. Default: as is. */
  within?<T>(run: () => Promise<T>): Promise<T>;
  /** Default 25, or TENANT_ISOLATION_RUNS. */
  readonly numRuns?: number;
  /** fast-check seed, to replay a failure. */
  readonly seed?: number;
}

export interface TenantIsolationReport {
  readonly runs: number;
  /** Each kind that threw at least once, with every distinct error as `Name: message`, in the order first seen. */
  readonly refused: ReadonlyMap<IsolationOperationKind, readonly string[]>;
  /** How many operations of each kind ran a statement (refused ones included); a kind the worlds never gave rows to is absent. */
  readonly ran: ReadonlyMap<IsolationOperationKind, number>;
}

export interface CheckedModel {
  readonly model: typeof ModelBase;
  readonly descriptor: IModelDescriptor;
  readonly table: string;
  readonly column: string;
  readonly primaryKey: string;
  /** The columns of the table's unique indexes besides the key. */
  readonly unique: ReadonlySet<string>;
  readonly connection: string;
  readonly driver: OrmDriver;
}

export interface CheckedOptions {
  readonly tenants: readonly [string, string];
  readonly models: readonly CheckedModel[];
  readonly operations: readonly IsolationOperationKind[];
  readonly numRuns: number;
}

function isModelClass(value: unknown): value is typeof ModelBase {
  return typeof value === 'function' && value.prototype instanceof ModelBase;
}

const KNOWN_KINDS: readonly string[] = ISOLATION_OPERATION_KINDS;

const isKind = (kind: string): kind is IsolationOperationKind => KNOWN_KINDS.includes(kind);

function checkModel(entry: IsolatedModel, index: number, orm: Orm): CheckedModel {
  const { model, table, column } = entry;
  const descriptor = isModelClass(model) ? extractModelDescriptor(model) : null;
  if (!isModelClass(model) || descriptor === null) throw new InvalidArgument(`tenantIsolation: models[${index}] is not a model class`);
  if (descriptor.TableName !== table) throw new InvalidArgument(`tenantIsolation: table '${table}' is not the table of ${model.name}, which maps '${descriptor.TableName}'`);
  if (!descriptor.Columns.some((c) => c.Name === column)) throw new InvalidArgument(`tenantIsolation: column '${column}' is not a column of ${model.name}`);
  // The operations bait with the other tenant's keys, one value each.
  if (descriptor.PrimaryKey.length !== 1) throw new InvalidArgument(`tenantIsolation: ${model.name} needs a primary key of one column`);
  const connection = descriptor.Connection ?? 'default';
  const driver = orm.Connections.get(connection);
  if (driver === undefined) throw new InvalidArgument(`tenantIsolation: the connection '${connection}' of ${model.name} is not open`);
  const unique = new Set(descriptor.Columns.filter((c) => c.Unique && !c.PrimaryKey).map((c) => c.Name));
  return { model, descriptor, table, column, primaryKey: descriptor.PrimaryKey[0], unique, connection, driver };
}

export function checkOptions(options: TenantIsolationOptions): CheckedOptions {
  const { tenants } = options;
  if (tenants.length !== 2 || tenants[0] === tenants[1]) throw new InvalidArgument('tenantIsolation: tenants must be two different tenants');
  if (options.models.length === 0) throw new InvalidArgument('tenantIsolation: models is empty');
  const models = options.models.map((entry, index) => checkModel(entry, index, options.orm));
  // The snapshot keys rows by table.
  const twice = models.find((m, index) => models.findIndex((other) => other.table === m.table) !== index);
  if (twice !== undefined) throw new InvalidArgument(`tenantIsolation: two models map the table '${twice.table}'`);
  const operations = options.operations ?? ISOLATION_OPERATION_KINDS;
  const kinds: readonly string[] = operations;
  const unknown = kinds.find((kind) => !isKind(kind));
  if (unknown !== undefined) throw new InvalidArgument(`tenantIsolation: '${unknown}' is not an operation kind`);
  if (operations.length === 0) throw new InvalidArgument('tenantIsolation: operations is empty');
  const numRuns = options.numRuns ?? (Number(process.env.TENANT_ISOLATION_RUNS) || 25);
  if (!Number.isInteger(numRuns) || numRuns < 1) throw new InvalidArgument(`tenantIsolation: numRuns must be a positive integer, got ${numRuns}`);
  return { tenants, models, operations, numRuns };
}
