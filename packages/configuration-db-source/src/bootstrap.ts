/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/require-await */
import { Autoinject, Injectable, Bootstrapper, DI, IContainer } from '@spinajs/di';
import { registerConfigurationSchema } from '@spinajs/configuration';
import { DbConfig, isConfigValueEqual } from './models/DbConfig.js';
import { DbConfigValueConverter } from './converter.js';
import CONFIGURATION_SCHEMA from './schemas/configuration.db.source.schema.js';
import { Configuration, IConfigEntryOptions, IConfigEntryOptions as IConfigEntryOptionsCommon, CONFIGURATION_PROPERTY, CONFIG_WATCH_INTERVAL } from '@spinajs/configuration-common';
import { extractModelDescriptor, IColumnDescriptor, InsertBehaviour, Orm } from '@spinajs/orm';
import { InternalLogger } from '@spinajs/internal-logger';
import { normalizeFileEntryOptions } from './file.js';
import { asSystem } from './system.js';
import { ConfiguratioDbSource } from './source.js';
import { SHARED_SCOPE, isBranchRow, wellScoped } from './branch-rows.js';

/**
 * watch interval, default 3 min
 */
const CONFIG_WATCH_TIMER_INTERVAL = 3 * 60 * 1000;

const LOG_CHANNEL = 'configuration-db-source';

type __dbCOnfigOptions = { path: string; options: IConfigEntryOptions & IConfigEntryOptionsCommon };

@Injectable(Bootstrapper)
export class DbConfigSourceBotstrapper extends Bootstrapper {
  @Autoinject(DbConfigValueConverter)
  protected Converter!: DbConfigValueConverter;

  // live - late registrations add to it, the watch timer reads it on every run
  private watchedSlugs = new Set<string>();

  /** Per watched row (scope and slug), the row value last refused and why; cleared once the row applies. */
  private refusedRows = new Map<string, { value: unknown; cause: string }>();

  /** Scope and slug of the watched rows `wellScoped` dropped: the reason depends on nothing else, so they warn once. */
  private droppedRows = new Set<string>();

  private armWatchTimer: (() => void) | null = null;

  private configuration: Configuration | null = null;

  /** Set once the exposed options were swept into the `configuration` table; late registrations sync one by one after it. */
  private tableReady = false;

  /** The authz domain whose service runs the queries as SYSTEM; the one holding the `configuration` model. */
  public authzDomain = 'root';

  /** What the last `bootstrap()` registered on DI; removed on `di.dispose` and by the next `bootstrap()`. */
  private listeners: Array<[string, (...args: unknown[]) => void]> = [];

  public async bootstrap(): Promise<void> {
    registerConfigurationSchema(CONFIGURATION_SCHEMA);
    this.unbind();
    this.tableReady = false;

    // persist & load exposed options as they get registered (eg. lazily resolved services).
    // Until the configuration table is ready those vars are handled by the sweep in
    // syncExposedOptions(), so skip them here to avoid failing db calls.
    this.listen(`di.registered.${CONFIGURATION_PROPERTY.key}`, (arg: unknown) => {
      const v = arg as __dbCOnfigOptions;
      if (!v.options || !v.options.expose) {
        return;
      }

      // synchronous, so a misdeclared file entry or an option the source would never load throws out of the registration itself
      const source = DI.get(ConfiguratioDbSource);
      source?.refuseExposedApart([v.path]);
      normalizeFileEntryOptions(v.path, v.options.exposeOptions);

      if (!this.tableReady) {
        return;
      }

      void this.syncConfigOption(v);
    });

    // The Orm resolves once its migrations are applied, so the table exists then unless the connection's Migration.Check
    // is 'warn' or 'off', or the Orm is a migration tool's ( it resolves before it migrates ): that boot syncs nothing.
    this.listen('di.resolved.Orm', (container: unknown, orm: unknown) => {
      void (async () => {
        try {
          if (await this.tableExists(orm as Orm)) {
            this.syncExposedOptions(container as IContainer);
          }
        } catch (err) {
          InternalLogger.error({ error: err }, 'Failed to check the configuration table', LOG_CHANNEL);
        }
      })();
    });

    this.listen('di.dispose', () => this.unbind());
  }

  /** Removes the DI listeners `bootstrap()` added. */
  public unbind(): void {
    for (const [event, listener] of this.listeners) {
      DI.off(event, listener);
    }

    this.listeners = [];
  }

  private listen(event: string, listener: (...args: unknown[]) => void): void {
    DI.on(event, listener);
    this.listeners.push([event, listener]);
  }

  private async tableExists(orm: Orm): Promise<boolean> {
    const descriptor = extractModelDescriptor(DbConfig)!;
    const driver = orm.Connections.get(descriptor.Connection!);

    if (!driver) {
      return false;
    }

    const database = driver.Options.Database;
    if (!database) {
      return await driver.schema().tableExists(descriptor.TableName);
    }

    // where DbConfig's queries go and the Orm reflects it; tableExists(name, Database) would read a schema on postgres
    return (await driver.schema().tableInfo(descriptor.TableName, database)) !== null;
  }

  /** Persists every exposed option registered so far and starts the watch timer; once per process. */
  private syncExposedOptions(container: IContainer): void {
    if (this.tableReady) {
      return;
    }

    this.tableReady = true;

    const vars = container
      .get(Array.ofType<__dbCOnfigOptions>(CONFIGURATION_PROPERTY.key))!
      .filter((x) => x.options)
      .filter((x) => x.options.expose);

    vars.forEach((v) => normalizeFileEntryOptions(v.path, v.options.exposeOptions));

    // insert all exposed config options (InsertOrIgnore - safe to repeat)
    void Promise.all(vars.map((v) => this.saveConfigOptions(v))).catch(async (err) => {
      InternalLogger.error({ error: err }, 'Failed to persist exposed config options to db', LOG_CHANNEL);

      // a sweep into a table that is not there must not send every late registration to it; the next signal sweeps again
      const orm = container.get(Orm);
      this.tableReady = orm ? await this.tableExists(orm).catch(() => false) : false;
    });

    vars.filter((x) => x.options.exposeOptions?.watch).forEach((x) => this.watchedSlugs.add(x.path));
    this.startWatchTimer(container);
  }

  /**
   * Persists (or ignores, if it already exists) an exposed config option in the db.
   *
   * Returns the insert promise so callers can await it - eg. before reading the
   * row back - instead of firing it and racing the read.
   */
  private async saveConfigOptions(v: __dbCOnfigOptions): Promise<void> {
    if (!v.options.expose) {
      return;
    }

    const type = v.options.exposeOptions?.type;

    // serialize the default value to its canonical stored form using the same
    // converter the model/source use, keyed off the declared `Type`.
    // toDB() is typed `any` upstream (IValueConverter) - `unknown` is the honest
    // narrowing since the concrete shape depends on `type` and isn't known here.
    // The path as column name makes a refused default name its option.
    const value = this.Converter.toDB(v.options.defaultValue, { Type: type } as any, { Name: v.path } as IColumnDescriptor, { TypeColumn: 'Type' }) as unknown;

    await asSystem(
      () =>
        DbConfig.insert(
          {
            Slug: v.path,
            Value: value,
            Group: v.options.exposeOptions?.group,
            Label: v.options.exposeOptions?.label,
            Description: v.options.exposeOptions?.description,
            Meta: v.options.exposeOptions?.meta,
            Required: v.options.required,
            Type: type,
            Watch: v.options.exposeOptions?.watch ?? false,
            Default: value ?? undefined,
            Exposed: true,
          },
          InsertBehaviour.InsertOrIgnore,
        ),
      this.authzDomain,
    );

    await this.syncMetadata(v);
  }

  /**
   * InsertOrIgnore leaves rows from an earlier release untouched, so label / group / meta / default
   * edits in code would never reach them. Rewrites the declared columns; `Value` stays whatever an
   * admin set.
   */
  private async syncMetadata(v: __dbCOnfigOptions): Promise<void> {
    const o = v.options.exposeOptions;
    // `Type` is a NOT NULL column: an untyped declaration has nothing valid to write there.
    if (!o?.type) {
      return;
    }

    const row = await this.sharedRow(v.path);
    if (!row) {
      return;
    }

    const upToDate = (row.Group ?? null) === (o.group ?? null) && (row.Label ?? null) === (o.label ?? null) && (row.Description ?? null) === (o.description ?? null) && row.Type === o.type && !!row.Watch === !!o.watch && !!row.Required === !!v.options.required && isConfigValueEqual(row.Meta ?? null, o.meta ?? null) && isConfigValueEqual(row.Default ?? null, v.options.defaultValue ?? null);

    if (upToDate) {
      return;
    }

    row.Group = o.group as string;
    row.Label = o.label;
    row.Description = o.description;
    row.Meta = o.meta;
    row.Type = o.type;
    row.Watch = o.watch ?? false;
    row.Required = !!v.options.required;
    row.Default = v.options.defaultValue;

    await asSystem(() => row.update(), this.authzDomain);
  }

  /**
   * Persists an exposed option and then loads its current db value into the live
   * configuration.
   *
   * Save and read are sequenced (await save -> read) so the read always observes
   * the inserted row - reading right after a fire-and-forget insert could miss it.
   */
  private async syncConfigOption(v: __dbCOnfigOptions): Promise<void> {
    try {
      await this.saveConfigOptions(v);

      const stored = await this.sharedRow(v.path);
      // the source skips rows an admin un-exposed, so their value must not reach the config here either
      if (!stored || stored.Exposed) {
        DI.get(Configuration)!.set(v.path, stored?.Value ?? v.options.defaultValue);
      }
    } catch (err) {
      InternalLogger.error({ error: err, path: v.path }, 'Failed to sync exposed config option ${path} with db', LOG_CHANNEL);
    }

    if (v.options.exposeOptions?.watch) {
      this.watchedSlugs.add(v.path);
      this.armWatchTimer?.();
    }
  }

  private async sharedRow(slug: string): Promise<DbConfig | undefined> {
    const row = await asSystem(() => DbConfig.where('Slug', slug).where('Scope', SHARED_SCOPE).first(), this.authzDomain);
    // MySQL compares Scope without case, so the query alone could answer `Shared`, a row the source ignores.
    return row?.Scope === SHARED_SCOPE ? row : undefined;
  }

  /**
   * One poll: reloads the watched config values from the db and pushes changes into the live
   * configuration. The watch timer calls it on every run; db errors are logged, not thrown.
   */
  public async refreshWatched(): Promise<void> {
    const cService = this.configuration ?? DI.get(Configuration)!;
    const scopeAndSlug = (r: DbConfig) => `${r.Scope} ${r.Slug}`;

    try {
      const result = await asSystem(() => DbConfig.select().whereIn('Slug', [...this.watchedSlugs]), this.authzDomain);
      const unseen = result.filter((r) => !this.droppedRows.has(scopeAndSlug(r)));
      const kept = wellScoped(unseen);
      unseen.filter((r) => !kept.includes(r)).forEach((r) => this.droppedRows.add(scopeAndSlug(r)));
      kept.filter((r) => Boolean(r.Exposed)).forEach((r) => this.applyWatched(cService, r));
    } catch (err) {
      InternalLogger.error({ error: err }, 'Failed to refresh watched config values from db', LOG_CHANNEL);
    }
  }

  /** Writes one polled row into the live configuration; a value the configuration refuses leaves the old one in place. */
  private applyWatched(cService: Configuration, row: DbConfig): void {
    // Not narrowed through `row`: DbConfig.Scope is a string, so the guard's false branch would make `row` never.
    const branch = isBranchRow(row) ? row.Scope : undefined;
    const key = branch === undefined ? row.Slug : `${branch} ${row.Slug}`;
    const refused = this.refusedRows.get(key);
    // Configuration logs every set() it refuses, so a row is tried again only once its value changed.
    if (refused !== undefined && isConfigValueEqual(refused.value, row.Value)) {
      return;
    }

    try {
      if (branch !== undefined) {
        if (!cService.setBranch(branch, row.Slug, row.Value)) throw new Error(`the configuration keeps no branches, so the row of ${branch} is not applied`);
      } else if (!isConfigValueEqual(cService.get(row.Slug), row.Value)) {
        // Slug is the canonical config path (same value passed to @Config); Group is display-only metadata.
        cService.set(row.Slug, row.Value);
      }
      this.refusedRows.delete(key);
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      this.refusedRows.set(key, { value: row.Value, cause });
      if (refused?.cause === cause) {
        return;
      }

      InternalLogger.error({ error: err, slug: row.Slug, scope: row.Scope ?? SHARED_SCOPE }, 'Watched config value ${slug} (${scope}) from db was refused, the previous value stays', LOG_CHANNEL);
    }
  }

  /**
   * Periodically reloads watched config values from the db and pushes changes
   * into the live configuration.
   *
   * Runs are chained one-after-another (the next run is scheduled only once the
   * previous one settles) so a slow or stuck query can never overlap / pile up,
   * and any db error is logged instead of becoming an unhandled rejection.
   *
   * The timer is armed only once something is watched - here, or later by the first
   * watched late registration (`armWatchTimer`).
   */
  private startWatchTimer(container: IContainer): void {
    const cService = container.get(Configuration)!;
    const interval = DI.get(CONFIG_WATCH_INTERVAL);
    const intervalMs = interval?.value || CONFIG_WATCH_TIMER_INTERVAL;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let armed = false;

    const scheduleNext = () => {
      if (disposed) {
        return;
      }
      // A poll is no reason to stay alive: a server keeps its process running on its own, a script ends.
      timer = setTimeout(() => void run(), intervalMs).unref();
    };

    const arm = () => {
      if (armed || disposed || this.watchedSlugs.size === 0) {
        return;
      }
      armed = true;
      scheduleNext();
    };

    this.configuration = cService;

    const run = async () => {
      try {
        await this.refreshWatched();
      } finally {
        scheduleNext();
      }
    };

    this.armWatchTimer = arm;
    arm();

    DI.once('di.dispose', () => {
      disposed = true;
      if (this.armWatchTimer === arm) {
        this.armWatchTimer = null;
      }
      if (timer) {
        clearTimeout(timer);
      }
    });
  }
}
