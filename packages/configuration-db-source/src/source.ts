/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable security/detect-object-injection */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { InternalLogger } from '@spinajs/internal-logger';
/* eslint-disable prettier/prettier */
import { BRANCHES_KEY, CONFIGURATION_PROPERTY, Configuration, ConfigurationSource, IConfigEntryOptions, IConfigLike } from '@spinajs/configuration-common';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { Autoinject, DI, Injectable, Singleton } from '@spinajs/di';
import { extractModelDescriptor, IDriverOptions, Orm, OrmDriver } from '@spinajs/orm';
import { IConfiguratioDbSourceConfig, IConfigurationEntry } from './types.js';
import _ from 'lodash';
import { DbConfigValueConverter } from './converter.js';
import { SHARED_SCOPE, isBranchRow, warnDropped, wellScoped } from './branch-rows.js';
import { fileWins } from './file-wins.js';
import { DbConfig } from './models/DbConfig.js';
import CONFIGURATION_SCHEMA from './schemas/configuration.db.source.schema.js';

@Singleton()
@Injectable(ConfigurationSource)
export class ConfiguratioDbSource extends ConfigurationSource {
  protected Connection!: OrmDriver;

  protected Configuration!: Configuration;

  protected Options!: IConfiguratioDbSourceConfig;

  /** True when `Connect()` opened a driver connection of its own instead of borrowing the ORM's. */
  protected OwnsConnection = false;

  @Autoinject(DbConfigValueConverter)
  protected Converter!: DbConfigValueConverter;

  public get Order(): number {
    // load as last, we want to have access to
    // connection options
    return 999;
  }

  public async Load(configuration: Configuration): Promise<IConfigLike> {
    this.Configuration = configuration;
    // schema defaults are applied only after all sources ran, so a partial object must be completed here
    this.Options = {
      connection: CONFIGURATION_SCHEMA.properties.connection.default,
      table: CONFIGURATION_SCHEMA.properties.table.default,
      ..._.omitBy(this.Configuration.get<Partial<IConfiguratioDbSourceConfig>>('configuration_db_source', {}), _.isUndefined),
    };

    this.refuseTableApartFromExposed();

    try {
      await this.Connect();
    } catch (err) {
      InternalLogger.error({ error: err, connection: this.Options.connection }, 'Failed to connect to database for configuration source (connection: ${connection})', 'configuration-db-source');
      return {}  as IConfigLike;
    }

    if (!this.Connection) {
      InternalLogger.warn({ connection: this.Options.connection }, 'No database connection available for configuration source (connection: ${connection}), skipping db config', 'configuration-db-source');
      return {}  as IConfigLike;
    }

    try {
      return await this.LoadEntries();
    } finally {
      if (this.OwnsConnection) {
        try {
          await this.Connection.disconnect();
        } catch (err) {
          InternalLogger.warn({ error: err, connection: this.Options.connection }, 'Failed to close configuration source connection ${connection}', 'configuration-db-source');
        }
      }
    }
  }

  protected async LoadEntries(): Promise<IConfigLike> {
    let tableExists = false;
    try {
      tableExists = await this.CheckTable();
    } catch (err) {
      InternalLogger.error({ error: err, table: this.Options.table }, 'Failed to check if configuration table ${table} exists', 'configuration-db-source');
      return {}  as IConfigLike;
    }

    if (tableExists === false) {
      InternalLogger.warn(`Table for db configuration source not exists. Please run migration before use !`, 'configuration-db-source');
      return {}  as IConfigLike;
    }

    let dbOptions: IConfigurationEntry[];
    try {
      // the database DbConfig's queries are qualified with, so the source reads the table the package writes
      const query = this.Connection.select<IConfigurationEntry[]>().from(this.Options.table);
      if (this.Connection.Options.Database) query.database(this.Connection.Options.Database);
      dbOptions = await query;
    } catch (err) {
      InternalLogger.error({ error: err, table: this.Options.table }, 'Failed to read configuration entries from table ${table}', 'configuration-db-source');
      return {}  as IConfigLike;
    }

    // only load rows that are actually exposed for runtime use. We filter in
    // memory instead of in SQL to stay driver-agnostic about how booleans are
    // stored.
    dbOptions = wellScoped(dbOptions.filter((entry) => Boolean((entry as unknown as { Exposed: unknown }).Exposed)));

    dbOptions = dbOptions.filter((entry) => {
      if (!fileWins(this.Configuration, entry.Slug)) return true;
      // The sweep inserts a row for every exposed option: only an edited one is worth a warning.
      if (entry.Value !== entry.Default) warnDropped(entry, 'configuration_db_source.fileWins lists it and a config file sets it');
      return false;
    });

    // the source reads raw rows (it deliberately avoids the ORM model), so we
    // convert each value with the same converter the model uses, keyed off the
    // row's `Type` column. A row it cannot read is dropped, so it does not stop the boot.
    dbOptions = dbOptions.filter((entry) => {
      try {
        entry.Value = this.Converter.fromDB(entry.Value as unknown as string, entry, { TypeColumn: 'Type' });
        return true;
      } catch (err) {
        InternalLogger.error({ error: err, slug: entry.Slug, scope: entry.Scope ?? SHARED_SCOPE, type: entry.Type }, 'configuration row ${slug} (${scope}) cannot be read as ${type}, skipped', 'configuration-db-source');
        return false;
      }
    });

    const final: IConfigLike = {} as IConfigLike;
    const rows = _.sortBy(dbOptions, (entry) => entry.Id);
    const checked = this.Configuration instanceof FrameworkConfiguration ? this.Configuration : undefined;
    // A copy of each value: a row on a key inside another row's value must not change that value.
    const shared = rows.filter((entry) => !isBranchRow(entry)).reduce<IConfigLike>((tree, entry) => _.set(tree, entry.Slug, _.cloneDeep(entry.Value)), {});
    const valid = new Set(Object.keys(shared).filter((root) => !checked?.violationsAdded([root], shared[root]).length));
    // A refused shared row would fail the boot after all sources ran, so it is dropped here. The rows of one root are checked
    // together, as two may be valid only together, and one by one when that fails. A branch row is checked with its branch.
    rows.forEach((entry) => {
      const branch = isBranchRow(entry);
      const violations = branch || valid.has(_.toPath(entry.Slug)[0]) ? [] : (checked?.violationsAdded(entry.Slug, entry.Value, final) ?? []);
      if (violations.length !== 0) {
        InternalLogger.error({ slug: entry.Slug, violation: violations.map((v) => `${v.path} ${v.message}`).join('; ') }, 'configuration row ${slug} refused: ${violation}', 'configuration-db-source');
        return;
      }

      InternalLogger.trace({ slug: entry.Slug, scope: entry.Scope ?? SHARED_SCOPE }, 'Loaded config ${slug} (${scope}) from db source', 'Configuration-db-source');
      _.set(final, branch ? [BRANCHES_KEY, entry.Scope, ..._.toPath(entry.Slug)] : entry.Slug, entry.Value);
    });

    InternalLogger.success(`DB configuration loaded`, 'Configuration-db-source');

    return final;
  }



  /**
   * Exposed and watched options are written and polled through `DbConfig`, so a source reading another table or
   * connection would never load them. Only a source with nothing exposed may read elsewhere, as a read-only store.
   */
  protected refuseTableApartFromExposed(): void {
    const exposed = (DI.get(Array.ofType<{ path: string; options?: IConfigEntryOptions }>(CONFIGURATION_PROPERTY.key)) ?? []).filter((x) => x.options?.expose);
    this.refuseExposedApart(exposed.map((x) => x.path));
  }

  /**
   * Throws when this source reads another table or connection than `DbConfig` while one of `paths` is exposed. The
   * bootstrapper calls it for an option declared after the load, such as one of a class imported from `system.dirs`.
   */
  public refuseExposedApart(paths: string[]): void {
    if (paths.length === 0 || this.Options === undefined) {
      return;
    }

    const descriptor = extractModelDescriptor(DbConfig)!;
    const read = { table: this.Options.table, connection: this.connectionName(this.Options.connection) };
    const written = { table: descriptor.TableName, connection: this.connectionName(descriptor.Connection ?? 'default') };
    if (read.table === written.table && read.connection === written.connection) {
      return;
    }

    throw new Error(
      `configuration_db_source reads table ${read.table} on connection ${read.connection}, but the exposed options ( ${paths.join(', ')} ) are written to and watched in table ${written.table} on connection ${written.connection}, where the DbConfig model is: drop configuration_db_source.table and .connection, or expose nothing`,
    );
  }

  private connectionName(name: string): string {
    return name === 'default' ? this.Configuration.get<string>('db.DefaultConnection', name) : name;
  }

  protected async CheckTable() {
    const database = this.Connection.Options.Database;
    if (!database) {
      return await this.Connection.schema().tableExists(this.Options.table);
    }

    // not tableExists(table, database): on postgres its second argument is a schema
    return (await this.Connection.schema().tableInfo(this.Options.table, database)) !== null;
  }

  protected async Connect() {
    // we use raw connection instead of ORM,
    // ORM requires configuration module to load first
    const dbConnections = this.Configuration.get<IDriverOptions[]>('db.Connections');

    if (!dbConnections) {
      throw new Error(`db.Connections configuration is not set, please check your config files or set proper db connection options`);
    }

    const dbConnection = this.connectionName(this.Options.connection);
    const cfgConnectionOptions = dbConnections.find((x) => x.Name === dbConnection);

    if (!cfgConnectionOptions) {
      throw new Error(`Connection for configuration-db-source named ${dbConnection} not exists, please check your default connection name or if ${dbConnection} exists in configuration.`);
    }

    InternalLogger.trace({ connection: dbConnection }, 'Using db connection ${connection}', 'Configuration-db-source');

    this.OwnsConnection = false;

    // create or get connection
    if (DI.has(Orm)) {
      this.Connection = DI.get(Orm)!.Connections.get(dbConnection)!;

      if (!this.Connection) {
        throw new Error(`ORM is available but connection '${dbConnection}' was not found in ORM connections. Available connections: ${[...DI.get(Orm)!.Connections.keys()].join(', ') || 'none'}`);
      }

      // verify the existing connection is alive
      try {
        const alive = await this.Connection.ping();
        if (!alive) {
          InternalLogger.warn({ connection: dbConnection }, 'Database connection ${connection} exists but ping failed, connection may be broken', 'configuration-db-source');
        }
      } catch (err) {
        InternalLogger.warn({ error: err, connection: dbConnection }, 'Database connection ${connection} ping check failed', 'configuration-db-source');
      }
    } else {
      if (!DI.check(cfgConnectionOptions.Driver)) {
        throw new Error(`ORM driver '${cfgConnectionOptions.Driver}' is not registered. Make sure the driver package is installed and properly imported.`);
      }

      this.Connection = DI.resolve<OrmDriver>(cfgConnectionOptions.Driver, [cfgConnectionOptions]);
      this.OwnsConnection = true;

      try {
        await this.Connection.connect();
      } catch (err) {
        InternalLogger.error(
          { error: err, connection: dbConnection, driver: cfgConnectionOptions.Driver, host: cfgConnectionOptions.Host, database: cfgConnectionOptions.Database ?? cfgConnectionOptions.Filename },
          'Failed to connect to database ${connection} (driver: ${driver}${?host}, host: ${host}${/host}${?database}, database: ${database}${/database})',
          'configuration-db-source',
        );

        // clean up the failed connection
        try {
          await this.Connection.disconnect();
        } catch {
          // ignore cleanup errors
        }

        throw err;
      }
    }
  }
}
