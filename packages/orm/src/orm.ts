import { BooleanValueConverter, DatetimeValueConverter, relationKeyColumns, TimeValueConverter } from './interfaces.js';
import type { IValueConverter } from './interfaces.js';
import { checkPendingProperties, effectiveManifestOf } from '@spinajs/configuration';
import { Configuration, normalizeEnvironment } from '@spinajs/configuration-common';
import { AsyncService, Autoinject, Container, DI, isConstructor } from '@spinajs/di';
import type { ClassInfo, Class, IContainer } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import _ from 'lodash';
import type { IColumnDescriptor, IDriverOptions, IModelDescriptor, IRuntimeConnectionLifetime, ModelColumnSource, OrmMigration } from './interfaces.js';
import { MODEL_STATIC_MIXINS, updateModelDescriptor } from './model.js';
import type { ModelBase } from './model.js';
import type { OrmDriver } from './driver.js';
import { errorMessage, InvalidOperation } from '@spinajs/exceptions';
import { OrmConnectionMissing, OrmException, PendingMigrationsException, RuntimeConnectionLimit } from './exceptions.js';
import { DateTime } from 'luxon';
import { extractModelDescriptor, extractOwnMigrationDescriptor } from './descriptor.js';
import { buildModelJsonSchema } from './schema.js';
import { TimeSpan } from '@spinajs/util';
import { MIGRATION_FILE_REGEXP } from './migration-runner.js';
import { MIGRATION_DI_SOURCE, mergeMigrationEnv, resolveMigrationEnv } from './migration-environment.js';
import { MigrationSource } from './migration-sources.js';
import { MODELS, ORM_CONNECTION, ORM_DB_VALUE_CONVERTERS } from './tokens.js';
import { ManifestMissing, type Manifest, type ModelEntry } from '@spinajs/manifest';
import { columnDrift, manifestColumns, manifestModelEntry, type IColumnDrift } from './manifest-model-source.js';
import { sqlDialectOf } from './sql-dialect.js';
import { installQueryExtensions, resolveQueryExtensions } from './extension-install.js';
import { ReplicaRouter } from './replica-router.js';
import { QueryResultCache } from './result-cache.js';
import { ConnectionRouter } from './connection-router.js';
import { OrmMigrator } from './migrator.js';
import { OrmMigrationGuard } from './migration-guard.js';
import { unmatchedTables } from './capture/middleware.js';

/**
 * Used to exclude sensitive data to others. eg. removed password field from cfg
 */
const CFG_PROPS = ['Database', 'User', 'Host', 'Port', 'Filename', 'Driver', 'Name'];

export interface IReloadTableInfoOptions {
  /** Read only these models; the others keep what the last read found. Default: every registered model. */
  models?: Array<Class<ModelBase>>;

  /**
   * Throw one OrmException listing every registered model whose table is missing, the models this call did not
   * read but recorded missing by an earlier read asked about again. Default false: warn per model read.
   */
  strict?: boolean;

  /**
   * Read the tables of `models` from this schema instead of the connection's own: the name `tableInfo()` takes, a schema
   * on PostgreSQL, a database on MySQL and SQL Server. A model the connection router keeps off its own connection is
   * read only this way.
   */
  schema?: string;
}

/** A registered model whose table `tableInfo()` did not find. */
export interface IMissingModelTable {
  model: string;
  table: string;
  /** The name the model's `@Connection` uses: a connection, an alias or `default`. */
  connection: string;
  /** The configured `Name` of the driver that name resolved to. */
  target: string;
}

/** Each model's decorator columns, copied before the first table read merged anything into them. */
const DECLARED_COLUMNS = new WeakMap<Class<ModelBase>, IColumnDescriptor[]>();

function declaredColumns(model: Class<ModelBase>, descriptor: IModelDescriptor): IColumnDescriptor[] {
  let declared = DECLARED_COLUMNS.get(model);
  if (!declared) {
    declared = descriptor.Columns.map((c) => ({ ...c }));
    DECLARED_COLUMNS.set(model, declared);
  }

  return declared.map((c) => ({ ...c }));
}

/** The `@Primary() @Uuid()` keys of a model: the constructor leaves them empty for the database to generate. */
function databaseGeneratedKeys(model: Class<ModelBase>, descriptor: IModelDescriptor): string[] {
  const uuids = new Set(declaredColumns(model, descriptor).filter((c) => c.Uuid).map((c) => c.Name));
  return descriptor.PrimaryKey.filter((key) => uuids.has(key) && (descriptor.PrimaryKeyGeneration.get(key) ?? 'auto') === 'auto');
}

/** What `setDefaults()` sets on every new instance. */
function filledOnCreate(model: Class<ModelBase>, descriptor: IModelDescriptor): string[] {
  const uuids = declaredColumns(model, descriptor).filter((c) => c.Uuid).map((c) => c.Name);
  return descriptor.Timestamps.CreatedAt ? [...uuids, descriptor.Timestamps.CreatedAt] : uuids;
}

function missingTablesList(missing: IMissingModelTable[]): string {
  return missing.map((m) => `model ${m.model}: table ${m.table} on connection ${m.connection}${m.target === m.connection ? '' : ` (${m.target})`}`).join('; ');
}

function missingTablesMessage(missing: IMissingModelTable[]): string {
  return `Missing tables (db.StrictTableCheck): ${missingTablesList(missing)}. Create them (run their migrations) or set db.StrictTableCheck to false`;
}

// a replica executes builders compiled by its primary's dialect
function assertReplicaDrivers(c: IDriverOptions): void {
  for (const [index, replica] of (c.Replicas ?? []).entries()) {
    if (replica.Driver !== undefined && replica.Driver !== c.Driver) {
      throw new OrmException(`read replica ${index} of connection ${c.Name} names driver ${replica.Driver}; a replica must use its primary's driver, ${c.Driver}`);
    }
  }
}

function strictMessage(missing: IMissingModelTable[], drift: IColumnDrift[]): string {
  const parts = missing.length > 0 ? [missingTablesMessage(missing)] : [];
  if (drift.length > 0) parts.push(`Column drift (db.StrictTableCheck): ${drift.map((d) => d.message).join('; ')}. Run the migrations that add them or set db.StrictTableCheck to false`);
  return parts.join(' ');
}

/**
 * Whether `container` can resolve the converter a column declares: the class is registered, or it extends one that
 * is. Drivers register the shipped converters, never the subclasses a model declares.
 */
function convertsWith(container: IContainer, converter: Class<unknown>): boolean {
  for (let type: unknown = converter; isConstructor(type); type = Object.getPrototypeOf(type)) {
    if (container.hasRegistered(type)) {
      return true;
    }
  }

  return false;
}

/** Only decorators set these; a manifest descriptor does not know them, so a value a decorator set wins over it. */
const DECORATOR_FLAGS: ReadonlyArray<keyof IColumnDescriptor> = ['Ignore', 'Virtual', 'Aggregate', 'Uuid', 'Converter'];

/** Defined values of `read` win over the declarations, except `kept` ones a declaration set; the columns only `read` has are added. */
function mergeColumns(declared: IColumnDescriptor[], read: IColumnDescriptor[], kept: ReadonlyArray<keyof IColumnDescriptor> = []): IColumnDescriptor[] {
  const merged = _.uniqBy(read, 'Name').map((c) => {
    const own = declared.find((x) => x.Name === c.Name);
    if (!own) {
      return { ...c };
    }

    // Merge only defined properties from table info
    Object.keys(c).forEach((key) => {
      const columnKey = key as keyof typeof c;
      if (c[columnKey] !== undefined && !(kept.includes(columnKey) && own[columnKey])) {
        (own as any)[columnKey] = c[columnKey];
      }
    });
    return own;
  });

  return _.unionBy(declared, merged, 'Name');
}

export class Orm extends AsyncService {
  public Models: Array<ClassInfo<ModelBase>> = [];

  public Migrations: Array<ClassInfo<OrmMigration>> = [];

  public Connections: Map<string, OrmDriver> = new Map<string, OrmDriver>();

  /** Read replicas per configured connection name, in the order `Replicas` lists them. */
  public Replicas: Map<string, OrmDriver[]> = new Map<string, OrmDriver[]>();

  /** Decides which connection a lookup by name gets: the last `ConnectionRouter` registered when the connections were created. */
  public Router: ConnectionRouter;

  /** The connections `addConnection()` registered, by name. */
  protected Runtime = new Map<string, { driver: OrmDriver; idleCloseMs?: number; capped: boolean }>();

  private _idleSweep: ReturnType<typeof setInterval> | null = null;

  /** The boot check this Orm ran, or skipped when a migration tool resolved it disabled. */
  protected MigrationGuard: OrmMigrationGuard;

  /** What the last read of each model's table found missing, for a strict check over models a pass did not read. */
  protected MissingTables = new Map<Class<ModelBase>, IMissingModelTable>();

  /** What the last read of each model found drifting from its manifest columns (`db.Models.Source = 'manifest'`). */
  protected Drift = new Map<Class<ModelBase>, IColumnDrift[]>();

  protected WarnedModelSource = false;

  /** Every drift of declared columns the last reads found (D9). */
  public get ColumnDrift(): IColumnDrift[] {
    return [...this.Drift.values()].flat();
  }

  @Autoinject()
  public Container: Container;

  @Logger('ORM')
  protected Log: Log;

  @Autoinject()
  protected Configuration: Configuration;

  public get StrictTableCheck(): boolean {
    return this.Configuration.get<boolean>('db.StrictTableCheck');
  }

  /**
   * Reads the columns of the registered models' tables into their descriptors; call it after creating tables on a
   * resolved Orm. A model whose table is missing keeps only its decorator columns and is logged, or, with `strict`,
   * fails the call. With `db.StrictTableCheck` on, `Orm.resolve()` fails on a missing table after the boot guard
   * passed.
   */
  public async reloadTableInfo(options: IReloadTableInfoOptions = {}): Promise<void> {
    const missing = await this.readTableInfo(options.models, options.schema);

    if (options.strict) {
      // what an earlier read found missing may exist by now ( created through a path no touch recorded, or by
      // another process ), so the driver is asked again rather than the record trusted
      const unread = options.models ? this.Models.filter((m) => (this.MissingTables.has(m.type) || this.Drift.has(m.type)) && !options.models!.includes(m.type)).map((m) => m.type as Class<ModelBase>) : [];
      if (unread.length > 0) {
        await this.readTableInfo(unread);
      }

      const all = this.Models.filter((m) => this.MissingTables.has(m.type)).map((m) => this.MissingTables.get(m.type)!);

      const drift = this.ColumnDrift.filter((d) => d.kind === 'missing');

      if (all.length > 0 || drift.length > 0) {
        throw new OrmException(strictMessage(all, drift));
      }

      this.warnDrift(this.ColumnDrift);
      return;
    }

    this.warnMissingTables(missing);
    // the drift of a model this call did not read was warned when it was read
    this.warnDrift(options.models ? options.models.flatMap((m) => this.Drift.get(m) ?? []) : this.ColumnDrift);
  }

  /** Reads `models` ( default: all ); resolves with the tables it found missing. */
  protected async readTableInfo(models?: Array<Class<ModelBase>>, schema?: string): Promise<IMissingModelTable[]> {
    const read = models ? this.Models.filter((m) => models.includes(m.type)) : this.Models;
    const missing: IMissingModelTable[] = [];
    const manifest = this.manifestModelSource();

    for (const m of read) {
      this.MissingTables.delete(m.type);
      this.Drift.delete(m.type);
      const descriptor = extractModelDescriptor(m.type);
      if (descriptor) {
        const connection = this.Connections.get(descriptor.Connection!);

        if (!connection) {
          this.Log.warn({ connection: descriptor.Connection, model: descriptor.Name }, 'Cannot find connection ${connection} in connection list (model ${model})');
          continue;
        }

        const converters = connection.Container.get(ORM_DB_VALUE_CONVERTERS);
        const entry = manifest ? this.manifestEntryOf(manifest, m.name, descriptor.TableName) : undefined;
        const dialect = sqlDialectOf(connection.constructor as abstract new (...args: never[]) => unknown);

        updateModelDescriptor(m.type, (d) => {
          d.Driver = connection;
        });

        // A table the router keeps off this connection is read only from a schema the caller names. TableMissing false
        // means such a read found the table; keep its columns, since declared columns alone would make the next write
        // drop the others.
        if (schema === undefined && !this.Router.hasOwnTable(m.type)) {
          updateModelDescriptor(m.type, (d) => {
            if (d.TableMissing !== false) {
              d.Columns = entry ? mergeColumns(declaredColumns(m.type, d), manifestColumns(entry, dialect), DECORATOR_FLAGS) : declaredColumns(m.type, d);
            }
          });
          continue;
        }

        const columns = await connection.schema().tableInfo(descriptor.TableName, schema ?? connection.Options.Database);
        if (columns) {
          updateModelDescriptor(m.type, (d) => {
            // Rebuilt from the declarations on every read: merging into the previous read would keep the columns a
            // migration dropped or renamed, and the converters their old types mapped to.
            // D9: with the manifest as the source, tableInfo() only feeds the drift check below
             // D9: with the manifest as the source, tableInfo() only feeds the drift check below.
            // Drivers report `Ignore: false` for every column, and only `@Ignore()` may decide it.
            d.Columns = entry ? mergeColumns(declaredColumns(m.type, d), manifestColumns(entry, dialect), DECORATOR_FLAGS) : mergeColumns(declaredColumns(m.type, d), columns, ['Ignore']);
            d.TableMissing = false;
            /**
             * Add coverters to columns set by decorators
             * eg. @CreatedAt decorator etc.
             */
            for (const [key, val] of descriptor.Converters) {
              const column = d.Columns.find((c) => c.Name === key);
              if (column) {
                if (convertsWith(connection.Container, val.Class)) {
                  column.Converter = connection.Container.resolve(val.Class);
                }
              }
            }

            // mark foreign key columns based on relation decorators ( if not foreign key is set in db explicit )
            // without this update / insert operations with populated data would fail
            const keyColumns = relationKeyColumns(descriptor);
            d.Columns.filter((c) => keyColumns.has(c.Name)).forEach((c) => {
              c.IsForeignKey = true;
            });

            /**
             * Add any other converted that is not set by decorators, but is set in container
             * for given column type eg. default boolean converter
             */
            d.Columns.forEach((c) => {
              if (!c.Converter) {
                const converterType = converters?.get(c.NativeType.toLocaleLowerCase());
                if (converterType) {
                  c.Converter = connection.Container.resolve<IValueConverter>(converterType);
                }
              }
            });

            // Build the model's JSON schemas from its columns. Two of them: what a client may
            // SEND (`Schema`) and what a SELECT hands BACK (`ResponseSchema`) are not the same
            // contract - see buildModelJsonSchema.
            d.Schema = buildModelJsonSchema(d);
            d.ResponseSchema = buildModelJsonSchema(d, 'response');
          });

          const drift = entry ? columnDrift(entry, columns, dialect, descriptor.Connection!, filledOnCreate(m.type, descriptor), databaseGeneratedKeys(m.type, descriptor)) : [];
          if (drift.length > 0) this.Drift.set(m.type, drift);
        } else {
          updateModelDescriptor(m.type, (d) => {
            d.Columns = entry ? mergeColumns(declaredColumns(m.type, d), manifestColumns(entry, dialect), DECORATOR_FLAGS) : declaredColumns(m.type, d);
            // the manifest lists every column, so its writes stay right once the table appears
            d.TableMissing = !entry;
          });

          const missingTable = { model: m.name, table: descriptor.TableName, connection: descriptor.Connection!, target: connection.Options.Name };
          this.MissingTables.set(m.type, missingTable);
          missing.push(missingTable);
        }
      }
    }

    return missing;
  }

  protected warnMissingTables(missing: IMissingModelTable[]): void {
    for (const m of missing) {
      this.Log.warn({ model: m.model, table: m.table, connection: m.connection }, 'Table ${table} of model ${model} does not exist on connection ${connection}; the model has no column info');
    }
  }

  protected warnDrift(drift: IColumnDrift[]): void {
    for (const d of drift) {
      this.Log.warn({ drift: d.message }, 'Column drift: ${drift}');
    }
  }

  // A warning, not a refusal: a process may lack the models of a table that another process of the application writes.
  protected warnUnmatchedRequiredTables(): void {
    const tables = this.Models.flatMap((m) => extractModelDescriptor(m.type)?.TableName ?? []);
    for (const table of unmatchedTables(this.Configuration.get<string[]>('db.WriteCapture.Required'), tables)) {
      this.Log.warn({ table }, 'db.WriteCapture.Required lists ${table}, and no model of this process has that table: here only its writes that go past a model are refused');
    }
  }

  /** `db.Models.Source = 'manifest'` holds in `require` mode only: any other mode may run without the manifest it reads. */
  protected manifestModelSource(): Manifest | undefined {
    if (this.Configuration.get<ModelColumnSource>('db.Models.Source') !== 'manifest') return undefined;
    const effective = effectiveManifestOf(this.Container);
    if (effective?.settings.mode === 'require') {
      this.registerManifestConverters();
      return effective.manifest;
    }
    if (!this.WarnedModelSource) {
      this.WarnedModelSource = true;
      this.Log.warn({ mode: effective?.settings.mode ?? 'off' }, 'db.Models.Source is manifest but system.manifest.mode is ${mode}, not require: model columns are read from the database');
    }
    return undefined;
  }

  /** A model the manifest does not list (stale manifest) keeps today's tableInfo() merge; failing the boot here would leave the connections open. */
  protected manifestEntryOf(manifest: Manifest, className: string, tableName: string): ModelEntry | undefined {
    try {
      return manifestModelEntry(manifest, className, tableName);
    } catch (err) {
      if (!(err instanceof ManifestMissing)) throw err;
      this.Log.warn({ model: className, table: tableName, reason: err.message }, '${reason}; model columns of ${model} are read from the database');
      return undefined;
    }
  }

  /**
   * Manifest descriptors name their type by ColumnType (`dateTime`, `date`), which the lowercased converter lookup does not
   * find among the default keys. Registered only for the manifest source: mysql reports `datetime`/`date` natively too,
   * and `Source = 'database'` must not change which converter those columns get.
   */
  protected registerManifestConverters(): void {
    if (this.Container.get(ORM_DB_VALUE_CONVERTERS)?.has('datetime')) return;
    this.Container.register(DatetimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'datetime');
    this.Container.register(DatetimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'date');
  }

  public async resolve(): Promise<void> {
    await super.resolve();

    // Before any connection opens, so a colliding extension fails the boot with nothing to close.
    installQueryExtensions(await resolveQueryExtensions(this.Container));

    try {
      await this.boot();
    } catch (err) {
      await this.abandonBoot();
      throw err;
    }
  }

  private async boot(): Promise<void> {
    await this.createConnections();

    // Every registered MigrationSource, merged, env-filtered and deduped. Deliberately BEFORE the
    // model registration below: a discovered file may declare models as well, and importing it
    // has to happen before `__models__` is read.
    for (const m of await this.discoverMigrations()) {
      this.registerMigration(m.type, m.file);
    }

    checkPendingProperties(this.Container);

    const models = DI.getRegisteredTypes<ModelBase>(MODELS.key);
    if (models) {
      models.forEach((m) => {
        this.registerModel(m);
      });
    }

    // A driver's tableInfo() may read the '__orm_db_value_converters__' map this registers.
    this.registerDefaultConverters();

    // A migration tool resolves the guard disabled first, and the Orm picks that one up.
    this.MigrationGuard = await this.Container.resolve(OrmMigrationGuard);

    if (this.MigrationGuard.Enabled) {
      // before the table read, so an unmigrated database is named by its migrations, not its missing tables
      await this.MigrationGuard.check(this);
    }

    const missing = await this.readTableInfo();
    const drift = this.ColumnDrift;
    const driftMissing = drift.filter((d) => d.kind === 'missing');

    // a migration tool boots before the tables it is about to create exist
    if ((missing.length > 0 || driftMissing.length > 0) && this.StrictTableCheck && this.MigrationGuard.Enabled) {
      throw new OrmException(strictMessage(missing, driftMissing));
    }

    if (this.MigrationGuard.Enabled) {
      this.warnMissingTables(missing);
    } else if (missing.length > 0) {
      const template = missing.length === 1 ? '1 model table does not exist yet; the migrations this tool runs may create it: ${list}' : '${count} model tables do not exist yet; the migrations this tool runs may create them: ${list}';
      this.Log.warn({ count: missing.length, list: missingTablesList(missing), tables: missing }, template);
    }
    this.warnDrift(drift);
    this.warnUnmatchedRequiredTables();

    this.wireRelations();
    this.applyModelMixins();

    // Last, so the boot's own selects never reach it; builders find the instance with `get`, as they find the ReplicaRouter.
    if (this.Container.hasRegistered(QueryResultCache)) {
      this.Container.resolve(QueryResultCache);
    }
  }

  /**
   * A rejected resolve caches no Orm, so nobody else could close the connections it opened; the enabled guard goes
   * too, or a migration tool resolved next in this container would get it back and refuse to start.
   */
  protected async abandonBoot(): Promise<void> {
    this.Container.uncache(OrmMigrationGuard);
    await this.dispose().catch((err: unknown) => this.Log.warn({ error: err }, 'Closing the connections of the failed boot failed'));
  }

  protected registerDefaultConverters() {
    this.Container.register(DatetimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, Date.name);
    this.Container.register(DatetimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, DateTime.name);
    this.Container.register(BooleanValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, Boolean.name);
    this.Container.register(BooleanValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'Bool');
    this.Container.register(BooleanValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, Boolean.name.toLowerCase());
    this.Container.register(BooleanValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'bool');
    this.Container.register(TimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'Time');
    this.Container.register(TimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, 'time');
    this.Container.register(TimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, TimeSpan.name.toLowerCase());
    this.Container.register(TimeValueConverter).asMapValue(ORM_DB_VALUE_CONVERTERS.key, TimeSpan.name);
  }

  protected wireRelations() {
    this.Models.forEach((x) => {
      const desc = extractModelDescriptor(x.type);
      if (!desc) return;

      desc.Relations.forEach((rel) => {
        // Skip relations without TargetModelType (e.g., Query relations)
        const declared = rel.TargetModelType;
        if (!declared) {
          return;
        }

        const type = _.isString(declared) ? declared : (extractModelDescriptor(declared)?.Name ?? declared.name);
        const found = this.Models.find((y) => y.name === type);

        if (!found) {
          throw new OrmException(`type ${type} not found for relation ${rel.Name} in model ${x.name} in file ${x.file}`);
        }

        rel.TargetModel = found.type;
      });
    });
  }

  /**
   *
   * Register model to ORM programatically so ORM can see it and use it. Sometimes dynamical model discovery is not possible eg.
   * in webpack evnironment. In such case we must tell ORM manually what to load.
   *
   * NOTE: use it in ORM constructor before ORM is resolved & model list used.
   *
   * @param model - model to register
   */
  protected registerModel<T extends ModelBase>(model: Class<T>) {
    this.Models.push({
      file: `${model.name}.registered`,
      name: model.name,
      type: model,
    });
  }

  /**
   * Everything every `MigrationSource` found, reduced to the migrations this environment runs.
   *
   * Three passes, in this order and for a reason each:
   *
   * - env resolution happens per ENTRY, before anything is merged, because it is the entry's FILE
   *   that carries the suffix;
   * - dedupe merges entries sharing a class name - the normal case, since a file discovered on
   *   disk is also registered through DI by the import that discovered it;
   * - filtering happens here rather than in `MigrationRunner.plan()` so a migration belonging to
   *   another environment never enters `Orm.Migrations` at all, and is therefore absent from
   *   `up`, `down` AND `status` alike.
   */
  protected async discoverMigrations(): Promise<Array<{ type: Class<OrmMigration>; file: string }>> {
    const sources = await this.Container.resolve(Array.ofType(MigrationSource));
    const merged = new Map<string, { type: Class<OrmMigration>; file: string; env?: string }>();

    for (const source of sources) {
      for (const found of await source.getMigrations()) {
        // OWN only - see the note on `extractOwnMigrationDescriptor`. A subclass that carries no
        // `@Migration()` of its own must be read as "no Env declared", not as whatever its nearest
        // decorated ancestor declared: a subclass does not inherit WHERE its parent runs.
        const descriptor = extractOwnMigrationDescriptor(found.type);
        const env = resolveMigrationEnv(found.name, found.file, descriptor?.Env);
        const previous = merged.get(found.name);

        if (!previous) {
          merged.set(found.name, { type: found.type, file: found.file, env });
          continue;
        }

        if (previous.type !== found.type) {
          // two DIFFERENT classes under one name - the runner records migrations by name, so only
          // one of them can ever be tracked. Nothing here can tell which is meant. The env merge
          // below is skipped on purpose: merging environments across two unrelated classes would
          // surface as "the same migration cannot belong to two environments", contradicting the
          // warning just logged - so the first entry is kept untouched instead.
          this.Log.warn({ migration: found.name, firstFile: previous.file, secondFile: found.file }, 'Two different migration classes are both named ${migration} ( ${firstFile} and ${secondFile} ) - keeping the first. Rename one of them.');
          continue;
        }

        // Prefer a real path over the '<di>' sentinel: each ClassInfo.file is meant to carry the
        // migration's actual origin, and a DI registration that resolved before the file-scan
        // source ran must not make the survivor forget the real path the same class was also
        // discovered at.
        const file = previous.file === MIGRATION_DI_SOURCE && found.file !== MIGRATION_DI_SOURCE ? found.file : previous.file;

        merged.set(found.name, {
          type: previous.type,
          file,
          env: mergeMigrationEnv(found.name, { env: previous.env, file: previous.file }, { env, file: found.file }),
        });
      }
    }

    const environment = normalizeEnvironment(this.Configuration.get<string>('process.env.APP_ENV', undefined));

    return [...merged.values()].filter((m) => {
      if (m.env === undefined || m.env === environment) {
        return true;
      }

      this.Log.trace({ migration: m.type.name, migrationEnv: m.env, environment }, 'Migration ${migration} belongs to environment ${migrationEnv} and this process runs as ${environment} - it is not registered');
      return false;
    });
  }

  /**
   *
   * Register migration to ORM programatically so ORM can see it and use it. Sometimes dynamical migration discovery is not possible eg.
   * in webpack evnironment. In such case we must tell ORM manually what to load.
   *
   * NOTE: use it in ORM constructor before ORM is resolved & migrate function used.
   *
   * @param model - model to register
   */
  protected registerMigration<T extends OrmMigration>(migration: Class<T>, file?: string) {
    // validated here as well as in the runner, and deliberately: this is the earliest point the
    // class is seen, so a migration nobody can order is refused before the Orm reports itself
    // resolved rather than at the first migration run, possibly in another process
    const match = migration.name.match(MIGRATION_FILE_REGEXP);
    const created = match && match.length === 3 ? DateTime.fromFormat(match[2], 'yyyy_MM_dd_HH_mm_ss') : null;

    if (created === null || !created.isValid) {
      throw new OrmException(`Migration file ${migration.name} have invalid name format ( invalid migration name,  expected: some_name_yyyy_MM_dd_HH_mm_ss got ${migration.name})`);
    }

    this.Migrations.push({
      file: file ?? `${migration.name}.registered`,
      name: `${migration.name}`,
      type: migration,
    });
  }

  private async createConnections() {
    const cConnections = this.Configuration.get<IDriverOptions[]>('db.Connections');

    for (const c of cConnections) {
      const parameters = _.pick(c, CFG_PROPS);
      this.Log.trace({ connection: c.Name, driver: c.Driver }, 'Trying to create connection name: ${connection}, driver: ${driver}');

      if (!this.Container.hasRegistered(c.Driver)) {
        throw new OrmException(`ORM connection driver ${c.Driver} not registered`);
      }
      assertReplicaDrivers(c);

      let driver: OrmDriver | null = null;
      try {
        driver = await this.Container.resolve<OrmDriver>(c.Driver, [c]);
      } catch (err) {
        this.Log.error({ driver: c.Driver, connection: c.Name, parameters }, 'Failed to resolve ORM driver ${driver} for connection ${connection} with parameters ${parameters}');
        throw new OrmException(`Failed to resolve ORM driver ${c.Driver} for connection ${c.Name}`, c, undefined, undefined, err);
      }

      try {
        await driver.connect();
      } catch (err) {
        this.Log.error({ error: err, connection: c.Name, driver: c.Driver, parameters }, 'Failed to connect to database for connection ${connection} (driver: ${driver}) with parameters ${parameters}');

        // Try to clean up driver resources on failed connection
        try {
          await driver.disconnect();
        } catch {
          // ignore cleanup errors
        }

        throw new OrmException(`Failed to connect to database for connection ${c.Name} (driver: ${c.Driver}). Check if the database server is running and accessible.`, c, undefined, undefined, err);
      }

      this.Connections.set(c.Name, driver);

      // a connection that was healthy at boot says nothing about one whose server has since
      // restarted, so the probe keeps running for the lifetime of the connection
      driver.Lifecycle.startHealthCheck();
      await this.createReplicas(c, driver);
      this.Log.success({ connection: c.Name, parameters }, 'Created ORM connection ${connection} with parameters ${parameters}');
    }

    const defaultConnection = this.Configuration.get<string>('db.DefaultConnection');
    if (defaultConnection) {
      if (!this.Connections.has(defaultConnection)) {
        throw new InvalidOperation(`default connection ${defaultConnection} not exists`);
      }

      this.Connections.set('default', this.Connections.get(defaultConnection)!);
    }

    // wire connection aliases
    // for example if we have module that uses conn name of db-user-session
    // and we want to wire it to some existinc connection instead creating new one
    const aliases = this.Configuration.get<Record<string, string>>('db.Aliases');
    for (const a in aliases) {
      const conn = aliases[a];
      if (!this.Connections.has(conn)) {
        // Packages default aliases for their own models; one that cannot resolve concerns only those models.
        this.Log.warn({ alias: a, connection: conn }, 'Connection alias ${alias} points at ${connection}, which does not exist; models and migrations on ${alias} are skipped');
        continue;
      }

      this.Connections.set(a, this.Connections.get(conn)!);
    }

    // register in container factory func for retrieving db connections
    // it will allow for easy access to it in modules
    this.Router = this.Container.resolve(ConnectionRouter);

    DI.register((_container: IContainer, connectionName?: string | null, model?: Class<ModelBase>) => (connectionName ? this.routed(model, connectionName) : null)).asToken(ORM_CONNECTION);
  }

  /** The driver a lookup of `base` gets. A name the router made up is never answered with the driver of `base`. */
  protected routed(model: Class<ModelBase> | undefined, base: string): OrmDriver | null {
    const name = this.Router.route(model, base);
    const driver = this.Connections.get(name);

    if (!driver && name !== base) {
      throw new OrmConnectionMissing(`the connection router sent "${base}" to "${name}", and no ORM connection answers to that name`, name);
    }

    return driver ?? null;
  }

  /**
   * Registers a connection after boot. It opens when its first statement or transaction needs it, never here, so a
   * lookup of `name` works at once. It has no read replicas and no health-check timer.
   */
  public addConnection(name: string, options: IDriverOptions, lifetime: IRuntimeConnectionLifetime = {}): void {
    if (this.Connections.has(name)) {
      throw new OrmException(`ORM connection ${name} already exists`);
    }

    if (!this.Container.hasRegistered(options.Driver)) {
      throw new OrmException(`ORM connection driver ${options.Driver} not registered`);
    }

    if ((options.Replicas ?? []).length > 0) {
      throw new OrmException(`ORM connection ${name}: a connection added at run time has no read replicas`);
    }

    const evicted = this.evictionFor(name, lifetime.maxOpen);

    const driver = this.Container.resolve<OrmDriver>(options.Driver, [{ ...options, Name: name }]);
    if (driver instanceof Promise) {
      throw new OrmException(`ORM connection ${name}: driver ${options.Driver} resolves asynchronously and cannot be added at run time`);
    }

    // a driver class without @NewInstance() is one object for the container: it already serves another connection
    if ([...this.Connections.values()].includes(driver)) {
      throw new OrmException(`ORM connection ${name}: driver ${options.Driver} hands out one shared instance; a connection needs a driver object of its own (@NewInstance())`);
    }

    for (const victim of evicted) {
      this.removeConnection(victim).catch((err: unknown) => {
        this.Log.warn({ error: err, connection: victim }, 'closing the evicted connection ${connection} failed');
      });
    }

    driver.Lifecycle.deferConnect(lifetime.prepare);
    this.Connections.set(name, driver);
    this.Runtime.set(name, { driver, idleCloseMs: lifetime.idleCloseMs, capped: lifetime.maxOpen !== undefined });
    this.armIdleSweep(lifetime.idleCloseMs);
  }

  /**
   * Takes a connection added at run time away: the name is free at once and the pool closes; work still running on the
   * driver fails with `OrmConnectionRemoved` at its next statement, as does any later use of the driver. A name nobody
   * has is ignored.
   */
  public removeConnection(name: string): Promise<void> {
    const entry = this.Runtime.get(name);
    if (!entry) {
      return this.Connections.has(name) ? Promise.reject(new OrmException(`ORM connection ${name} was created at boot and cannot be removed`)) : Promise.resolve();
    }

    this.Runtime.delete(name);
    this.Connections.delete(name);
    return entry.driver.Lifecycle.retire();
  }

  /** Closes the run-time connections idle for their `idleCloseMs` and resolves with their names. Runs on a timer of the Orm. */
  public async closeIdleConnections(now: number = Date.now()): Promise<string[]> {
    const closed: string[] = [];

    for (const [name, entry] of [...this.Runtime]) {
      if (entry.idleCloseMs !== undefined && entry.idleCloseMs > 0 && (await entry.driver.Lifecycle.closeIfIdle(entry.idleCloseMs, now))) {
        closed.push(name);
      }
    }

    return closed;
  }

  /**
   * The least recently used idle run-time connections to remove so that one more fits under `maxOpen`. Only connections
   * that were themselves added with `maxOpen` count and can be removed: a connection added without it has another owner.
   */
  protected evictionFor(name: string, maxOpen?: number): string[] {
    const capped = [...this.Runtime].filter(([, entry]) => entry.capped);
    if (maxOpen === undefined || capped.length < maxOpen) {
      return [];
    }

    const excess = capped.length - maxOpen + 1;
    const idle = capped.filter(([, entry]) => entry.driver.Lifecycle.Idle).sort(([, a], [, b]) => a.driver.Lifecycle.LastUse - b.driver.Lifecycle.LastUse);

    if (idle.length < excess) {
      throw new RuntimeConnectionLimit(`ORM connection ${name} would be one more than the at most ${maxOpen} connections added at run time, and none of them is idle`);
    }

    return idle.slice(0, excess).map(([victim]) => victim);
  }

  private armIdleSweep(idleCloseMs?: number): void {
    if (idleCloseMs === undefined || idleCloseMs <= 0 || this._idleSweep !== null) {
      return;
    }

    // half the first period asked for, at least a second: a later, shorter period closes at most one sweep late
    this._idleSweep = setInterval(
      () => {
        void this.closeIdleConnections();
      },
      Math.max(1000, Math.floor(idleCloseMs / 2)),
    );
    this._idleSweep.unref();
  }

  private async createReplicas(primaryOptions: IDriverOptions, primary: OrmDriver): Promise<void> {
    const replicas: OrmDriver[] = [];

    for (const [index, replica] of (primaryOptions.Replicas ?? []).entries()) {
      const options: IDriverOptions = { ...primaryOptions, ...replica, Name: `${primaryOptions.Name}:replica:${index}`, Replicas: undefined, Migration: undefined, DefaultConnection: false };
      const driver = await this.Container.resolve<OrmDriver>(options.Driver, [options]);

      try {
        await driver.connect();
      } catch (err) {
        // a replica that is down at boot only loses its reads; its health check keeps reconnecting
        this.Log.warn({ error: err, connection: options.Name }, 'Read replica ${connection} is unreachable at boot; its selects go to the primary until it answers');
      }

      driver.Lifecycle.startHealthCheck();
      replicas.push(driver);
      // in the loop: when a later replica fails the boot, dispose() closes the ones listed here
      this.Replicas.set(primaryOptions.Name, replicas);
    }

    if (replicas.length > 0) {
      this.Container.resolve(ReplicaRouter).register(primary, replicas);
    }
  }

  /**
   * Called by `@Model` for a model declared after this Orm resolved: the Orm does not adopt it, so its static methods
   * stay the `ModelBase` stubs.
   *
   * @internal
   */
  public lateModel(type: Class<ModelBase>): void {
    this.Log.warn({ model: type.name }, 'Model ${model} was registered after the Orm resolved; its static methods are not installed. Import it before DI.resolve(Orm)');
  }

  private applyModelMixins() {
    this.Models.forEach((m) => {
      // tslint:disable-next-line: forin
      for (const mixin in MODEL_STATIC_MIXINS) {
        m.type[mixin] = (MODEL_STATIC_MIXINS as any)[mixin].bind(m.type);
      }
    });
  }

  /** Closes every connection. One that fails to close does not keep the others open: all failures come in one `AggregateError`. */
  public async dispose(): Promise<void> {
    if (this._idleSweep) {
      clearInterval(this._idleSweep);
      this._idleSweep = null;
    }

    // first error per name: a driver stored under `default` or an alias too is closed again, and that error hides the cause
    const failed = new Map<string, unknown>();
    const close = async (driver: OrmDriver, closing: () => Promise<unknown>) => {
      try {
        await closing();
      } catch (err) {
        if (!failed.has(driver.Options.Name)) failed.set(driver.Options.Name, err);
      }
    };

    // an Orm made without its constructor (test doubles) has no Runtime and no Replicas map
    for (const [name, { driver }] of [...(this.Runtime ?? [])]) {
      await close(driver, () => this.removeConnection(name));
    }

    for (const driver of [...this.Connections.values(), ...[...(this.Replicas?.values() ?? [])].flat()]) {
      driver.Lifecycle.stopHealthCheck();
      await close(driver, () => driver.disconnect());
      driver.Transactions.releaseStorage();
    }

    if (failed.size > 0) {
      const messages = [...failed].map(([name, err]) => `${name}: ${errorMessage(err)}`);
      throw new AggregateError(failed.values(), `ORM connections failed to close: ${messages.join('; ')}`);
    }
  }
}

/**
 * A migration tool's boot ( `@spinajs/orm-cli`, tests, desktop apps ): the Orm without the boot guard or the
 * `db.StrictTableCheck` check, and the migrator over it. Call it before anything else resolves the Orm in `container`,
 * and in the container that registers the Orm when an application registers its own: an Orm booted as an application
 * is refused. A boot that failed leaves nothing cached, so the tool can run after it.
 */
export async function resolveMigrationTool(container: IContainer = DI.RootContainer): Promise<OrmMigrator> {
  // a cached guard keeps the options it was first resolved with
  if ((await container.resolve(OrmMigrationGuard, [{ Enabled: false }])).Enabled) {
    throw new OrmException('resolveMigrationTool() needs the boot guard disabled, but the guard in this container is enabled: the Orm here was ( or will be ) booted as an application. Resolve the migration tool before anything resolves the Orm or OrmMigrationGuard in this container, or uncache Orm, OrmMigrator and OrmMigrationGuard together first');
  }

  let orm: Orm;
  try {
    orm = await container.resolve(Orm);
  } catch (err) {
    // the guard here is disabled, so the one that threw is in the parent that registers the Orm and builds it
    if (err instanceof PendingMigrationsException) {
      throw new OrmException('resolveMigrationTool(): the Orm is built in a parent container that registers it, and its boot guard there is enabled: resolve the migration tool in the container that registers the Orm', undefined, undefined, undefined, err);
    }

    throw err;
  }

  if (bootedInParent(container, orm)) {
    throw new OrmException('resolveMigrationTool(): the Orm this container sees was booted as an application in a parent container: resolve the migration tool in that container before anything resolves the Orm there, or in a container that resolves its own Orm');
  }

  const migrator = await container.resolve(OrmMigrator, [orm]);

  // a singleton keeps the Orm it was first built with, which an Orm uncached alone leaves behind
  if (migrator.Orm !== orm) {
    throw new OrmException('The cached OrmMigrator runs over an Orm that is no longer cached: uncache Orm and OrmMigrator together ( or DI.clearCache() ) before resolving the migration tool again');
  }

  return migrator;
}

function bootedInParent(container: IContainer, orm: Orm): boolean {
  if (container.isCached(orm)) {
    return false;
  }

  for (let c = container.Parent; c; c = c.Parent) {
    if (c.isCached(orm)) {
      return c.get(OrmMigrationGuard, false)?.Enabled === true;
    }
  }

  return false;
}
