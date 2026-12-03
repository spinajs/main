import '@spinajs/log';
import '@spinajs/orm-postgres';
import '@spinajs/orm-sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, SoftDelete } from '@spinajs/orm';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage, OrmHistoryCoverage_2026_11_25_00_00_00, OrmHistory_2026_11_16_00_00_00 } from '@spinajs/orm-history';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';

import { registerReplayState } from '../../src/index.js';

export type Dialect = 'sqlite' | 'pglite' | 'postgres';

/** sqlite and PGlite in every run; the Postgres server when the environment names its port, as audit-orm's dialect suites do. */
export const DIALECTS: readonly Dialect[] = process.env.ORM_TEST_POSTGRES_PORT === undefined ? ['sqlite', 'pglite'] : ['sqlite', 'pglite', 'postgres'];

/** The replay window of the suites; every write phase is a pause apart, wider than it. */
export const WINDOW = { beforeMs: 20, afterMs: 20 };
const PAUSE_MS = 60;
export const pause = (): Promise<void> => sleep(PAUSE_MS);

export const failure = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

@Connection('sqlite')
@Model('rp_doc_sqlite')
export class SqliteDoc extends ModelBase {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public owner!: string;

  public status!: string;
}

@Connection('pglite')
@Model('rp_doc_pglite')
export class PgliteDoc extends ModelBase {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public owner!: string;

  public status!: string;
}

@Connection('postgres')
@Model('rp_doc_postgres')
export class PostgresDoc extends ModelBase {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public owner!: string;

  public status!: string;
}

/** A second entity on sqlite, for the budget the entities of one view share. */
@Connection('sqlite')
@Model('rp_note_sqlite')
export class SqliteNote extends ModelBase {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public owner!: string;

  public status!: string;
}

/** A doc whose delete sets `deleted_at`, so history records `soft_delete` and `restore`. */
@Connection('sqlite')
@Model('rp_bin_sqlite')
export class SqliteBin extends ModelBase {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public owner!: string;

  public status!: string;

  public deleted_at!: string | null;
}
// By hand: the decorator refuses a property whose declared type is not luxon's DateTime, which this package does not use.
Reflect.apply(SoftDelete(), undefined, [SqliteBin.prototype, 'deleted_at']);

export type DocClass = typeof SqliteDoc;
export const DOCS: Readonly<Record<Dialect, DocClass>> = { sqlite: SqliteDoc, pglite: PgliteDoc, postgres: PostgresDoc };
for (const model of [SqliteDoc, PgliteDoc, PostgresDoc, SqliteNote, SqliteBin]) registerReplayState(model);

export const entityOf = (dialect: Dialect): string => `rp_doc_${dialect}`;
export const doc = (id: string, owner: string, status = 'draft'): { id: string; owner: string; status: string } => ({ id, owner, status });

/**
 * Writes k1, k3, k5 and k7 before the instant it answers; after it, k1 is updated, k2 inserted, k3 deleted and k7 moved
 * to another owner. Every phase is a pause apart.
 */
export async function world(model: DocClass): Promise<Date> {
  await model.insert([doc('k1', 'ann'), doc('k3', 'ann'), doc('k5', 'bob'), doc('k7', 'ann')]);
  await pause();
  const t = new Date();
  await pause();
  await model.update({ status: 'final' }).where('id', 'k1');
  await model.insert(doc('k2', 'bob'));
  await model.destroy().where('id', 'k3');
  await model.update({ owner: 'bob' }).where('id', 'k7');
  await pause();
  return t;
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const POSTGRES = {
  Driver: 'orm-driver-postgres',
  Name: 'postgres',
  Host: 'localhost',
  Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432),
  User: 'postgres',
  Password: 'postgres',
  Database: process.env.ORM_TEST_POSTGRES_DATABASE ?? 'postgres',
};

export interface ReplayDbOptions {
  readonly config?: Record<string, unknown>;
  readonly register?: (container: IContainer) => void;
}

/** One ORM over sqlite `:memory:` (the default connection, migrated when opened), PGlite and, when named, the Postgres server. */
export class ReplayDb {
  private constructor(
    private readonly app: TestApp,
    private readonly orm: Orm,
    private readonly pglite: TestDatabase,
  ) {}

  static async open(options: ReplayDbOptions = {}): Promise<ReplayDb> {
    const pglite = await createTestDatabase({ connection: 'pglite', migrate: false });
    const connections: unknown[] = [{ Driver: 'orm-driver-sqlite', Name: 'sqlite', Filename: ':memory:' }, pglite.config, ...(DIALECTS.includes('postgres') ? [POSTGRES] : [])];
    let app: TestApp | undefined;
    try {
      app = await createTestApp({ config: { logger: SILENT, db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: connections }, ...options.config }, register: options.register });
      const { orm } = await migrateTestDatabase(app.container);
      return new ReplayDb(app, orm, pglite);
    } catch (err) {
      // A failing dispose must not replace the error that made open() fail.
      await app?.dispose().catch(() => undefined);
      await pglite.dispose().catch(() => undefined);
      throw err;
    }
  }

  driver(dialect: Dialect): OrmDriver {
    const driver = this.orm.Connections.get(dialect);
    if (!driver) throw new Error(`ReplayDb: no connection ${dialect}`);
    return driver;
  }

  resolve<T>(type: Class<T>): Promise<T> {
    return this.app.resolve(type);
  }

  /** Empty history trail and coverage tables on the connection of `dialect`, and an empty table of its doc model. */
  async reset(dialect: Dialect): Promise<void> {
    const driver = this.driver(dialect);
    await new OrmHistory_2026_11_16_00_00_00().down(driver);
    await new OrmHistory_2026_11_16_00_00_00().up(driver);
    await new OrmHistoryCoverage_2026_11_25_00_00_00().down(driver);
    await new OrmHistoryCoverage_2026_11_25_00_00_00().up(driver);
    await this.table(dialect, entityOf(dialect));
  }

  /** Drops and creates a table of the doc shape on `dialect`, with the soft-delete column when asked. */
  async table(dialect: Dialect, name: string, softDelete = false): Promise<void> {
    const schema = this.driver(dialect).schema();
    await schema.dropTable(name).ifExists();
    await schema.createTable(name, (t) => {
      t.text('id').primaryKey();
      t.text('owner');
      t.text('status');
      if (softDelete) t.dateTime('deleted_at');
    });
    await this.orm.reloadTableInfo();
  }

  /** Records the coverage of `models` from now, a pause before the writes it vouches for. */
  async cover(...models: DocClass[]): Promise<void> {
    await DI.resolve(HistoryCoverage).record(models);
    await pause();
  }

  async close(): Promise<void> {
    await this.app.dispose();
    await this.pglite.dispose();
  }
}
