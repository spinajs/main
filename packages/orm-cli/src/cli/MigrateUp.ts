import { CliCommand, Command, Option } from '@spinajs/cli';
import { Log, Logger } from '@spinajs/log-common';
import { DI } from '@spinajs/di';
import { Orm, OrmException, OrmMigration, OrmMigrator, PlacementMigrations } from '@spinajs/orm';
import type { IPlacementMigrationReport } from '@spinajs/orm';
import { resolveCliMigrator } from '../orm.js';

export interface IMigrateUpCommandOptions {
  name?: string;
  fake?: boolean;
  connection?: string;
  skipSeed?: boolean;
  dryRun?: boolean;
}

/** What `execute()` resolves with, for a caller that runs the command in-process instead of through the bin. */
export interface IMigrateUpResult {
  /**
   * The migrations the shared run applied, or recorded as applied with `--fake`; empty for `--dry-run` and for a run
   * refused because placements were asked for with `--name`, `--connection` or `--fake`.
   */
  applied: OrmMigration[];

  /**
   * Set after a full run when db.StrictTableCheck finds a registered model without its table, so the application
   * will not boot. Its message names each such model and table.
   */
  tableCheckError?: OrmException;

  /** What the placements ( tenant schemas ) did, when the unit of work asked for them. */
  placements?: IPlacementMigrationReport;
}

/** The lines `migrate-up` prints for the placements it migrated, and whether the run failed. */
export function describePlacements(report: IPlacementMigrationReport): { readonly failed: boolean; readonly lines: readonly string[] } {
  if (report.aborted !== undefined) return { failed: true, lines: [`Placements were not migrated: ${report.aborted}`] };
  if (report.outcomes.length === 0) return { failed: false, lines: ['No placement to migrate'] };
  const lines = report.outcomes.map((o) => (o.status === 'failed' ? `Placement ${o.placement}: FAILED - ${o.error ?? 'no message'}` : `Placement ${o.placement}: ${o.status}${o.executed.length > 0 ? ` ( ${o.executed.join(', ')} )` : ''}`));
  return { failed: report.outcomes.some((o) => o.status === 'failed'), lines };
}

/**
 * Runs `OrmMigrator.migrate()`, the deploy step an application's boot checks for: the pending migrations, a re-read of
 * the table info they touched, then their `data()` seeds ( none with `--fake` or `--skip-seed` ).
 */
@Command('migrate-up', 'Runs pending ORM migrations and their data() seeds on every configured connection')
@Option('-n, --name [name]', false, 'run a single migration, by class name')
@Option('-c, --connection [connection]', false, 'limit the run to one connection, by name')
@Option('-f, --fake', false, 'record the migrations as applied without executing them')
@Option('--skip-seed', false, "apply without running the migrations' data() seeds")
@Option('--dry-run', false, 'print what would be applied, in order, and apply nothing')
export class MigrateUpCommand extends CliCommand {
  @Logger('ORM-CLI')
  protected Log: Log;

  /**
   * The bin reads `process.exitCode` instead, which a failed table check or placement still sets. `void` in the result
   * type keeps subclasses that override this with `Promise<void>` compiling; an override must return the inherited
   * result, otherwise an in-process caller gets nothing back, which does not mean success.
   */
  public async execute(options: IMigrateUpCommandOptions): Promise<IMigrateUpResult | void> {
    const placements = await this.requestedPlacements();

    // Refused before the shared run: applying it and then refusing the placements would leave a half-run that exits 1.
    if (placements !== undefined && !options.dryRun && (options.name || options.connection || options.fake)) {
      this.Log.error('Placements ( tenant schemas ) are not migrated with --name, --connection or --fake, so nothing was applied: run migrate-up without them, or without the placement scope');
      process.exitCode = 1;
      return { applied: [] };
    }

    const migrator = await resolveCliMigrator();

    if (options.dryRun) {
      if (placements !== undefined) {
        this.Log.warn('--dry-run plans the shared migrations only; the placements ( tenant schemas ) are not listed');
      }
      await this.printPlan(migrator, options);
      return { applied: [] };
    }

    const executed = await migrator.migrate({ name: options.name, fake: options.fake, connection: options.connection, skipSeed: options.skipSeed });
    const orm = await DI.resolve(Orm);
    const result: IMigrateUpResult = { applied: executed };

    await this.reportRun(migrator, executed, options);

    // A run narrowed by --name or --connection says nothing about the tables of the migrations it left out.
    if (!options.name && !options.connection) {
      const tableCheckError = await this.checkModelTables(orm, options.fake);
      if (tableCheckError) {
        result.tableCheckError = tableCheckError;
      }
    }

    if (placements !== undefined) {
      const report = await this.migratePlacements(placements);
      if (report) {
        result.placements = report;
      }
    }

    return result;
  }

  /** The `PlacementMigrations` a registered package serves, when the unit of work asks for placements (`--tenant`, `--all-tenants`). */
  protected async requestedPlacements(): Promise<PlacementMigrations | undefined> {
    if (!DI.RootContainer.hasRegistered(PlacementMigrations)) {
      return undefined;
    }

    const placements = await DI.resolve(PlacementMigrations);
    return placements.requested() ? placements : undefined;
  }

  /** `--dry-run`: the plan on stdout, like `migrate-status`, and exit code 1 when something would run or is blocked. */
  protected async printPlan(migrator: OrmMigrator, options: IMigrateUpCommandOptions): Promise<void> {
    const plan = await migrator.plan({ name: options.name, connection: options.connection });
    const applying = plan.filter((e) => !e.failed);
    const failed = plan.filter((e) => e.failed);

    if (plan.length === 0) {
      console.log('Nothing to apply');
      return;
    }

    if (applying.length > 0) {
      console.log(`Would apply ${applying.length} migration(s), in this order ( BATCH  CONNECTION  MIGRATION ):`);
      applying.forEach((e) => console.log(`  ${e.batch}  ${e.connection}  ${e.name}`));
    }

    if (failed.length > 0) {
      console.log(`Blocked by ${failed.length} FAILED migration(s), the run stops at the first one ( BATCH  CONNECTION  MIGRATION ):`);
      failed.forEach((e) => console.log(`  ${e.batch}  ${e.connection}  ${e.name}  FAILED - blocks ${e.connection}, run migrate-resolve`));
    }

    process.exitCode = 1;
  }

  /** Logs what the run applied; an empty named run goes to `explainEmptyNamedRun()`. */
  protected async reportRun(migrator: OrmMigrator, executed: OrmMigration[], options: IMigrateUpCommandOptions): Promise<void> {
    if (executed.length > 0) {
      this.Log.success(
        { count: executed.length, migrations: executed.map((m) => m.constructor.name) },
        options.fake ? 'Recorded as applied ( --fake, nothing was executed ) ${count} migration(s): ${migrations}' : 'Applied ${count} migration(s): ${migrations}',
      );
      return;
    }

    if (!options.name) {
      if (options.connection) {
        this.Log.info({ connection: options.connection }, 'No pending migrations on connection ${connection} - it is already up to date ( --connection was given, other connections were not touched )');
      } else {
        this.Log.info('No pending migrations - every configured connection is already up to date');
      }
      return;
    }

    // A named run that applied nothing is ambiguous at this level, and the two readings could not
    // be further apart: the migration is already applied ( fine ), or it never ran because the
    // connection it declares is missing from this deployment and the runner only WARNED about it.
    // `up()` throws outright on a name nothing is registered under, so a typo is already excluded
    // here. `status()` reports exactly the connections that ARE configured, which makes "absent
    // from status" the reliable signal for the second case.
    await this.explainEmptyNamedRun(migrator, options.name, options.connection);
  }

  /**
   * The application boot this step precedes refuses a model whose table is missing (db.StrictTableCheck), so the
   * step fails here, after the migrations it applied, rather than at the first start. Resolves with the check's
   * error, which `execute()` returns as `tableCheckError`; an override must return it too, for the same reason as on
   * `execute()`.
   */
  protected async checkModelTables(orm: Orm, fake?: boolean): Promise<OrmException | void> {
    // The boot already warned about every missing table of a lenient configuration.
    if (!orm.StrictTableCheck) {
      return;
    }

    try {
      await orm.reloadTableInfo({ strict: orm.StrictTableCheck });
    } catch (err) {
      if (!(err instanceof OrmException)) {
        throw err;
      }

      this.Log.error({ reason: err.message }, fake ? 'Migrations are recorded as applied ( --fake ), but the application will not boot: ${reason}' : 'Migrations are applied, but the application will not boot: ${reason}');
      process.exitCode = 1;
      return err;
    }
  }

  /**
   * The placements the unit of work asks for, after the shared migrations. Resolves with their report, which
   * `execute()` returns as `placements`; an override must return it too, for the same reason as on `execute()`.
   */
  protected async migratePlacements(placements: PlacementMigrations): Promise<IPlacementMigrationReport | void> {
    const report = await placements.run();
    const { failed, lines } = describePlacements(report);
    for (const line of lines) {
      if (failed) this.Log.error({ line }, '${line}');
      else this.Log.info({ line }, '${line}');
    }

    if (failed) {
      process.exitCode = 1;
    }

    return report;
  }

  /**
   * Turns an empty `up(name)` into a statement about what actually happened - and a non-zero exit
   * code whenever the requested schema change is not in the database, so a deploy script cannot
   * march past it believing "0 applied" meant "nothing left to do".
   *
   * `status()` here is deliberately NOT narrowed by `--connection`: with the filter on, "the
   * migration lives on a connection this run excluded" is the likeliest reason the run was empty,
   * and a narrowed report could not tell that from "not registered at all".
   */
  protected async explainEmptyNamedRun(migrator: OrmMigrator, name: string, connection?: string): Promise<void> {
    const entry = (await migrator.Runner.status()).find((e) => e.name === name);

    if (!entry) {
      this.Log.error({ migration: name }, "Migration ${migration} did NOT run: it is registered, but the connection it declares is not configured here ( or the class carries no @Migration('connection') decorator ). Nothing was applied.");
      process.exitCode = 1;
      return;
    }

    if (entry.applied) {
      this.Log.info({ migration: name, connection: entry.connection, batch: entry.batch ?? '-' }, 'Migration ${migration} is already applied on connection ${connection} ( batch ${batch} ) - nothing to do');
      return;
    }

    // `--connection` resolves through aliases, so the requested name and the connection reported
    // here can differ while naming the same driver. Stated as a possibility rather than as fact
    // for exactly that reason - the alternative readings below are printed either way.
    if (connection) {
      this.Log.error(
        { migration: name, requestedConnection: connection, connection: entry.connection },
        'Migration ${migration} did NOT run, and --connection ${requestedConnection} was given while the migration belongs to connection ${connection}. Drop --connection, or point it at ${connection}.',
      );
    }

    if (entry.failed) {
      this.Log.error({ migration: name, connection: entry.connection }, 'Migration ${migration} did NOT run - it is in the FAILED state on connection ${connection}. It blocks every later migrate-up on that connection until migrate-resolve records what really happened.');
    } else {
      this.Log.error({ migration: name, connection: entry.connection }, 'Migration ${migration} did NOT run and is still pending on connection ${connection} - check migrate-status');
    }

    process.exitCode = 1;
  }
}
