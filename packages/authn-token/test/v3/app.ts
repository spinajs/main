import '@spinajs/log';
import { DI } from '@spinajs/di';
import type { ContainerSnapshot, IContainer } from '@spinajs/di';
import type { ILogEntry, LogLevel, MemoryTarget } from '@spinajs/log';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';

import '../../src/index.js';

export interface TokenAppOptions {
  /** The `authn` section of the configuration; the schemas fill the rest. */
  readonly authn?: Record<string, unknown>;
  /** A file for a suite that opens its database more than once. Default `:memory:`. */
  readonly filename?: string;
  readonly register?: (container: IContainer) => void;
}

/** A root app over a database without tables; the caller migrates it and disposes the app. */
export async function createTokenApp(options: TokenAppOptions = {}): Promise<{ readonly app: TestApp; readonly db: TestDatabase }> {
  const db = await createTestDatabase({ dialect: 'sqlite' });
  const app = await createTestApp({
    config: {
      logger: { targets: [{ name: 'Records', type: 'MemoryTarget', limit: 1000 }], rules: [{ name: '*', level: 'trace', target: 'Records' }] },
      db: { DefaultConnection: 'default', Connections: [{ ...db.config, ...(options.filename ? { Filename: options.filename } : {}) }] },
      authn: options.authn ?? {},
    },
    register: options.register,
  });
  return { app, db };
}

/**
 * One migrated app for the tests of the enclosing `describe`. What a test registers or resolves in the root container
 * and what it sets in the `authn` configuration is undone after it; the rows stay.
 */
export function useTokenApp(options: TokenAppOptions | (() => TokenAppOptions) = {}): () => TestApp {
  let app: TestApp | undefined;
  let authn: unknown;
  let container: ContainerSnapshot | undefined;

  before(async function () {
    this.timeout(15_000);
    const created = await createTokenApp(typeof options === 'function' ? options() : options);
    app = created.app;
    authn = structuredClone(app.config.get('authn'));
    await created.db.migrate(app.container);
  });

  beforeEach(() => {
    container = app!.container.snapshot();
    recorder().clear();
  });

  afterEach(async () => {
    app!.config.set('authn', structuredClone(authn));
    await app!.container.restore(container!);
  });

  after(async () => app?.dispose());

  return () => app!;
}

export function connection(): OrmDriver {
  return DI.get(Orm)!.Connections.get('default')!;
}

const recorder = () => DI.resolve<MemoryTarget>('MemoryTarget');

/** What the app logged in this test, at one level or at all of them, oldest first. */
export function logged(level?: LogLevel): readonly ILogEntry[] {
  return recorder()
    .getRecords()
    .filter((entry) => level === undefined || entry.Level === level);
}

/**
 * Inserts a `users` row and returns its `Id`. Creates the table when missing,
 * with the columns `@spinajs/users` leaves after its migrations and authz-rbac's
 * `AuthzRbacDropUserRole` (no `Role`); this package does not depend on users.
 */
export async function insertUserRow(uuid: string, driver: OrmDriver = connection()): Promise<number> {
  if (!(await driver.schema().tableExists('users'))) {
    await driver.schema().createTable('users', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Uuid', 36).notNull();
      table.string('Email', 64).unique().notNull();
      table.string('Password', 128).notNull();
      table.string('Login', 64).notNull();
      table.boolean('IsActive').notNull().default().value(0);
      table.dateTime('CreatedAt').notNull().default().dateTime();
      table.dateTime('DeletedAt');
      table.dateTime('LastLoginAt');
    });
    await driver.index().unique().table('users').name('user_uuid_idx').columns(['Uuid']);
    await driver.index().unique().table('users').name('user_login_idx').columns(['Login']);
  }

  const result = await driver
    .insert()
    .into('users')
    .values({ Uuid: uuid, Email: `${uuid}@spinajs.test`, Password: 'not-a-hash', Login: uuid, IsActive: 1 });

  return result.LastInsertId;
}
