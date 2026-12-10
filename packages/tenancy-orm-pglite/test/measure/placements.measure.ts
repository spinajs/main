import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';

import { refreshPlacedColumns } from '@spinajs/tenancy-orm';
// registers the placement drivers of PGlite and PostgreSQL
import '../../src/index.js';
import { PlacedInvoice, SharedUser, declarePlaced, forgetPlaced, provisionSchema } from '../support/placed-models.js';
import { POSTGRES, onAdmin, postgresReachable } from '../support/postgres.js';
import { inTenant } from '../support/scope.js';
import { seedTenant } from '../support/tenants.js';
import { TestTenantModels } from '../support/tenant-models.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const SCHEMAS = Number(process.env.TD05_SCHEMAS ?? 500);
const PG_DATABASE = 'v4_td_05b_placement_columns_measure';
// The server is shared with other lanes: stop opening tenant connections at this share of its max_connections.
const PG_SHARE = 0.5;

interface Measured {
  target: string;
  schemas: number;
  opened: number;
  stoppedAt: string;
  openMsP50: number;
  openMsP95: number;
  openMsMax: number;
  secondPassMs: number;
  registered: number;
  serverConnections: number;
  heapMb: number;
  rssMb: number;
}

const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);
const at = (sorted: number[], share: number): number => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
const report = (result: Measured): void => void process.stdout.write(`TD05 ${JSON.stringify(result)}\n`);

function numberIn(rows: unknown, column: string): number {
  const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
  const value: unknown = row !== null && typeof row === 'object' ? Reflect.get(row, column) : undefined;
  return Number(value ?? 0);
}

const postgres = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  Driver: 'orm-driver-postgres',
  Name: 'td5',
  ...POSTGRES,
  Database: PG_DATABASE,
  Migration: { Check: 'off' },
  ...extra,
});

async function boot(connection: Record<string, unknown>, register: (container: IContainer) => unknown, orm: Record<string, unknown>): Promise<{ app: TestApp; orm: Orm; base: PostgresOrmDriver }> {
  const app = await createTestApp({
    config: {
      logger: SILENT,
      db: { DefaultConnection: 'td5', StrictTableCheck: false, Connections: [connection], Aliases: { tenancy: 'td5' } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, orm },
    },
    register: (container) => {
      register(container);
      declarePlaced(container.resolve(TestTenantModels));
    },
  });
  const migrated = (await migrateTestDatabase(app.container)).orm;
  const base = migrated.Connections.get('td5');
  if (!(base instanceof PostgresOrmDriver)) throw new Error('the measured connection is not a PostgreSQL or PGlite connection');
  return { app, orm: migrated, base };
}

async function measure(target: string, orm: Orm, base: PostgresOrmDriver, serverLimit: number): Promise<Measured> {
  const ids = Array.from({ length: SCHEMAS }, (_, i) => `m${String(i).padStart(4, '0')}`);
  for (const id of ids) {
    await seedTenant({ id, placement: { kind: 'schema', schema: `ms_${id}` } });
    await provisionSchema(orm, base, `ms_${id}`);
  }
  await refreshPlacedColumns(`ms_${ids[0] ?? ''}`);
  await new SharedUser({ Id: 1, Name: 'ann' }).insert();

  const serverConnections = async (): Promise<number> =>
    serverLimit === 0 ? 0 : numberIn(await base.executeOnDb('SELECT count(*)::int AS n FROM pg_stat_activity', [], QueryContext.Select), 'n');

  const openMs: number[] = [];
  let stoppedAt = 'all tenants opened';
  for (const id of ids) {
    if (serverLimit > 0 && (await serverConnections()) >= serverLimit * PG_SHARE) {
      stoppedAt = `${Math.round(PG_SHARE * 100)}% of max_connections (${serverLimit}) reached`;
      break;
    }
    const started = performance.now();
    await inTenant(id, () => PlacedInvoice.where('Id', '>', 0));
    openMs.push(performance.now() - started);
  }

  const again = performance.now();
  for (const id of ids.slice(0, openMs.length)) await inTenant(id, () => SharedUser.where('Id', 1).first());
  const secondPassMs = Math.round(performance.now() - again);

  const sorted = [...openMs].sort((a, b) => a - b);
  const memory = process.memoryUsage();
  return {
    target,
    schemas: SCHEMAS,
    opened: openMs.length,
    stoppedAt,
    openMsP50: at(sorted, 0.5),
    openMsP95: at(sorted, 0.95),
    openMsMax: Math.round(sorted.at(-1) ?? 0),
    secondPassMs,
    registered: [...orm.Connections.keys()].filter((name) => name.includes('@')).length,
    serverConnections: await serverConnections(),
    heapMb: mb(memory.heapUsed),
    rssMb: mb(memory.rss),
  };
}

// Not a *.test.ts file: the package suite never runs it. Every tenant connection stays registered (the worst case for
// sockets and memory), with the tenancy.orm.pool defaults an application gets.
describe('TD5 measurement: tenant connections for many schemas', function () {
  this.timeout(60 * 60 * 1000);
  let live = false;
  const dropDatabase = (): Promise<void> => onAdmin([`DROP DATABASE IF EXISTS "${PG_DATABASE}" WITH (FORCE)`]);

  before(async () => {
    // a port that answers while the server behind it is down fails at the first statement
    live = (await postgresReachable()) && (await dropDatabase().then(() => true, () => false));
    if (!live && process.env.ORM_TEST_POSTGRES_REQUIRED === '1') throw new Error(`PostgreSQL at ${POSTGRES.Host}:${POSTGRES.Port} is unreachable and ORM_TEST_POSTGRES_REQUIRED=1`);
    if (live) await onAdmin([`CREATE DATABASE "${PG_DATABASE}"`]);
  });

  after(async () => {
    forgetPlaced();
    if (live) await dropDatabase();
  });

  it('on one PGlite instance', async () => {
    const db = await createTestDatabase({ connection: 'td5' });
    const { app, orm, base } = await boot(db.config, (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite'), { maxOpenPlacements: SCHEMAS + 10, idleCloseMs: 0 });
    try {
      const result = await measure('pglite', orm, base, 0);
      report(result);
      expect(result.opened).to.equal(SCHEMAS);
    } finally {
      await app.dispose();
      await db.dispose();
    }
  });

  it('on one PostgreSQL server', async function () {
    if (!live) this.skip();
    const { app, orm, base } = await boot(postgres(), (c) => c.register(PostgresOrmDriver).as('orm-driver-postgres'), { maxOpenPlacements: SCHEMAS + 10, idleCloseMs: 0 });
    try {
      const limit = numberIn(await base.executeOnDb('SHOW max_connections', [], QueryContext.Select), 'max_connections');
      const result = await measure('postgres', orm, base, limit);
      report(result);
      expect(result.opened).to.be.greaterThan(0);
    } finally {
      await app.dispose();
    }
  });

  // PGlite has one session, so only a real server shows a tenant's search path left on a reused pooled client.
  it('never hands a tenant search path to a client of the base pool (PostgreSQL, Pool.Max 1)', async function () {
    if (!live) this.skip();
    const { app, orm, base } = await boot(postgres({ Pool: { Min: 0, Max: 1 } }), (c) => c.register(PostgresOrmDriver).as('orm-driver-postgres'), { pool: { Max: 1 } });
    const current = (driver: PostgresOrmDriver): Promise<unknown> => driver.executeOnDb('SELECT current_schema() AS s', [], QueryContext.Select);
    try {
      for (const id of ['pa', 'pb']) {
        await seedTenant({ id, placement: { kind: 'schema', schema: `td05p_${id}` } });
        await provisionSchema(orm, base, `td05p_${id}`);
      }
      await refreshPlacedColumns('td05p_pa');
      await new SharedUser({ Id: 1, Name: 'ann' }).insert();
      const own = await current(base);
      for (let round = 0; round < 3; round++) {
        for (const id of ['pa', 'pb']) {
          await inTenant(id, async () => {
            await SharedUser.where('Id', 1).first();
            const tenant = orm.Connections.get(`td5@${id}`);
            if (!(tenant instanceof PostgresOrmDriver)) throw new Error(`no tenant connection td5@${id}`);
            expect(await current(tenant)).to.deep.equal([{ s: `td05p_${id}` }]);
          });
          expect(await current(base)).to.deep.equal(own);
        }
      }
    } finally {
      await app.dispose();
    }
  });
});
