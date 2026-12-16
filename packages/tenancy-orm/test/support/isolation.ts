import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { MigrationTransactionMode, Orm, QueryContext, extractModelDescriptor } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import '@spinajs/orm-pglite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { IsolatedModel } from '@spinajs/testing-orm/tenancy';

// registers the configuration schema and the query middleware before the Orm resolves
import { TenantModels } from '../../src/index.js';
import { bootApp } from './app.js';
import { Folder, Invoice, InvoiceLine, InvoiceTag, Tag } from './models.js';
import { POSTGRES, onAdmin, postgresReachable } from './rls-app.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const MIGRATION = { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } };

/** The tenant models of `order`, as `TenantModels.all()` lists them, in that order. A subclass with a table of its own (ArchivedInvoice) is listed under its base too: keep the base's own table. */
export function isolationModels(order: readonly object[]): IsolatedModel[] {
  return DI.resolve(TenantModels)
    .all()
    .filter((entry) => order.includes(entry.model) && extractModelDescriptor(entry.model)?.TableName === entry.table)
    .sort((x, y) => order.indexOf(x.model) - order.indexOf(y.model));
}

/**
 * Belongs-to targets first. Left out: Memo (its soft-delete and archive filters meet confine()'s grouping) and Note
 * (tenant column `org`) until a follow-up; Badge, Ledger and ArchivedInvoice add no shape. No included relation reads them.
 */
export const ISOLATION_ORDER: readonly object[] = [Tag, Invoice, InvoiceLine, InvoiceTag, Folder];

/** Per unit: an invoice with two lines and a tag linked to it, and a folder root with two children. The tenant layer stamps the tenant. */
export async function isolationRows(tenant: string, size: number): Promise<void> {
  for (let i = 0; i < size; i++) {
    const code = `${tenant}-i${i}`;
    await Invoice.insert({ code, status: `${tenant}-s${i}`, carrier_id: null });
    const [invoice] = await Invoice.where('code', code);
    await InvoiceLine.insert([
      { invoice_id: invoice.Id, sku: `${tenant}-l${i}a` },
      { invoice_id: invoice.Id, sku: `${tenant}-l${i}b` },
    ]);
    await Tag.insert({ name: `${tenant}-t${i}` });
    const [tag] = await Tag.where('name', `${tenant}-t${i}`);
    await InvoiceTag.insert({ invoice_id: invoice.Id, tag_id: tag.Id, note: `${tenant}-n${i}` });
    await Folder.insert({ name: `${tenant}-r${i}`, parent_id: null });
    const [root] = await Folder.where('name', `${tenant}-r${i}`);
    await Folder.insert([
      { name: `${tenant}-r${i}a`, parent_id: root.Id },
      { name: `${tenant}-r${i}b`, parent_id: root.Id },
    ]);
  }
}

export interface Booted {
  readonly orm: Orm;
  dispose(): Promise<void>;
}

async function booted(app: TestApp, cleanup: () => Promise<void> = () => Promise.resolve()): Promise<Booted> {
  return {
    orm: await app.resolve(Orm),
    dispose: async () => {
      try {
        await app.dispose();
      } finally {
        await cleanup();
      }
    },
  };
}

async function migrated(connection: Record<string, unknown>): Promise<TestApp> {
  // InvoiceView maps INVOICE, which PostgreSQL and a case-sensitive MySQL keep apart from invoice: no boot check of model tables.
  const db = { DefaultConnection: 'main', StrictTableCheck: false, Connections: [{ ...connection, Name: 'main', Migration: MIGRATION }], Aliases: { tenancy: 'default' } };
  const app = await createTestApp({ config: { logger: SILENT, db } });
  try {
    await migrateTestDatabase(app.container);
  } catch (err) {
    await app.dispose();
    throw err;
  }
  return app;
}

export const bootSqlite = async (): Promise<Booted> => booted(await bootApp());

export const bootPglite = async (): Promise<Booted> => booted(await migrated({ Driver: 'orm-driver-pglite', Filename: ':memory:' }));

function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Skips (undefined) when the server does not answer, unless `required`; a server that accepts and then drops counts as not answering. */
async function onServer(where: string, required: boolean, open: (database: string) => Promise<Booted>, admin: (statement: string) => Promise<void>, answers: () => Promise<boolean>): Promise<Booted | undefined> {
  const skip = (detail: string): undefined => {
    if (required) throw new Error(`${where} is unreachable (${detail}) and it is required`);
    console.warn(`      ${where} is unreachable (${detail}), suite skipped`);
    return undefined;
  };
  if (!(await answers())) return skip('no connection');
  const database = `td_03d_iso_${randomBytes(4).toString('hex')}`;
  try {
    await admin(`CREATE DATABASE ${database}`);
  } catch (err) {
    return skip(err instanceof Error ? err.message : String(err));
  }
  try {
    return await open(database);
  } catch (err) {
    await admin(`DROP DATABASE IF EXISTS ${database}`);
    throw err;
  }
}

/** A database of its own on the server at ORM_TEST_POSTGRES_PORT (default 15432), dropped by dispose(). */
export const bootPostgres = (): Promise<Booted | undefined> =>
  onServer(
    `PostgreSQL at ${POSTGRES.Host}:${POSTGRES.Port}`,
    process.env.ORM_TEST_POSTGRES_REQUIRED === '1',
    async (database) => booted(await migrated({ Driver: 'orm-driver-postgres', ...POSTGRES, Database: database }), () => onAdmin([`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`])),
    (statement) => onAdmin([statement]),
    postgresReachable,
  );

const MYSQL = { Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1', Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306), User: process.env.ORM_TEST_MYSQL_USER ?? 'root', Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root' };

async function onMysqlAdmin(statement: string): Promise<void> {
  const admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'tenancy-orm-mysql-admin', Driver: 'orm-driver-mysql', ...MYSQL, Database: 'mysql' }]);
  await admin.connect();
  try {
    await admin.executeOnDb(statement, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}

/** A database of its own on the server at ORM_TEST_MYSQL_PORT (default 13306), dropped by dispose(). */
export const bootMysql = (): Promise<Booted | undefined> =>
  onServer(
    `MySQL at ${MYSQL.Host}:${MYSQL.Port}`,
    process.env.ORM_TEST_MYSQL_REQUIRED === '1',
    async (database) => booted(await migrated({ Driver: 'orm-driver-mysql', ...MYSQL, Database: database }), () => onMysqlAdmin(`DROP DATABASE IF EXISTS ${database}`)),
    onMysqlAdmin,
    () => reachable(MYSQL.Host, MYSQL.Port),
  );
