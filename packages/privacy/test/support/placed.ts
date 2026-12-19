import { randomBytes } from 'node:crypto';

import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Connection, Model, QueryContext, updateModelDescriptor } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { PgliteOrmDriver, execOnSharedPglite } from '@spinajs/orm-pglite';
import type { TenantState } from '@spinajs/tenancy';
import { SchemaTenantProvisioner, Tenant, TenantModel, refreshPlacedColumns } from '@spinajs/tenancy-orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { TEST_PGLITE_INSTANCE, createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { DateTime } from 'luxon';

// The production scope, so TenantModels.isolationOf, forEachTenant and runInTenant are what the route asks.
import '../../src/tenancy/index.js';
import { PersonalDataRegistry } from '../../src/index.js';
import { PV_BASE_MODELS, PV_DDL, PV_PLACED, PV_TABLES, PvPick, PvVisit } from '../models/placed.js';
import { CONFIG, applyDecorator } from './db.js';

const TOKEN = '0123456789abcdef0123456789abcdef';

export interface PvTenant {
  readonly id: string;
  readonly state: TenantState;
  /** undefined: the tenant has no schema (a deleted one). */
  readonly schema?: string;
}

export interface PvApp {
  readonly app: TestApp;
  readonly base: PgliteOrmDriver;
  readonly tenants: readonly PvTenant[];
  /** Rows of `table`: a placed table of `tenant`, or a table of the base schema. */
  rows(table: string, tenant?: string): Promise<Record<string, unknown>[]>;
  dispose(): Promise<void>;
}

export interface PvBootOptions {
  /** Models loaded beside PV_BASE_MODELS; schema mode when in PV_PLACED. */
  readonly extra?: readonly ModelBaseClass[];
  readonly register?: (container: IContainer) => void;
  /** Laid over the `tenancy` section. */
  readonly tenancy?: Readonly<Record<string, unknown>>;
  /** false: the placed columns are read at the first tenant statement, as in a process that has served no tenant yet. */
  readonly columnsAtBoot?: boolean;
  /** Column SQL by table, laid over PV_DDL. */
  readonly ddl?: Readonly<Record<string, string>>;
  /** Base models left out of the boot. */
  readonly without?: readonly ModelBaseClass[];
}

const SEEDED: readonly (readonly [string, TenantState, boolean])[] = [
  ['acme', 'active', true],
  ['globex', 'active', true],
  ['initech', 'suspended', true],
  ['hooli', 'deleting', true],
  ['umbrella', 'deleted', false],
  ['stark', 'provisioning', false],
];

async function sql(base: PgliteOrmDriver, text: string): Promise<Record<string, unknown>[]> {
  const out: unknown = await base.executeOnDb(text, [], QueryContext.Select);
  return Array.isArray(out) ? out.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
}

async function seedTenant(id: string, state: TenantState, schema: string | undefined): Promise<void> {
  const now = DateTime.utc();
  await new TenantModel({
    id,
    slug: id,
    name: id,
    state,
    domains: [],
    placement: schema ? { kind: 'schema', schema } : null,
    settings: {},
    ...(schema ? { lifecycle: { schemaToken: TOKEN } } : {}),
    created_at: now,
    updated_at: now,
  }).insert();
}

/**
 * sqlite beside `pv`, a schema of the process-wide PGlite instance. Tenants acme and globex (active), initech
 * (suspended), hooli (deleting, with a schema), umbrella (deleted, none) and stark (provisioning, none yet); user 42 has in each schema an order 1 with
 * a note and a pick of their newsletter, and a row-mode visit per tenant; user 7 has order 2 in acme.
 */
export async function bootPv(options: PvBootOptions = {}): Promise<PvApp> {
  const db: TestDatabase = await createTestDatabase({ connection: 'pv' });
  const models = [...PV_BASE_MODELS.filter((m) => !options.without?.includes(m)), ...(options.extra ?? [])];
  const ddlOf = (table: string): string => options.ddl?.[table] ?? PV_DDL.get(table) ?? '';
  const app = await createTestApp({
    config: { ...CONFIG, db: { ...CONFIG.db, Connections: [...CONFIG.db.Connections, db.config], Aliases: { tenancy: 'pv' } }, tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, ...options.tenancy } },
    register: (c) => {
      c.register(PgliteOrmDriver).as('orm-driver-pglite');
      for (const model of models) {
        applyDecorator(Connection('pv'), model);
        applyDecorator(Model(PV_TABLES.get(model) ?? ''), model);
        if (PV_PLACED.has(model)) Tenant({ isolation: 'schema', column: false })(model);
      }
      Tenant()(PvVisit);
      options.register?.(c);
    },
  });

  const placed = models.filter((m) => PV_PLACED.has(m)).map((m) => PV_TABLES.get(m) ?? '');
  const shared = models.filter((m) => !PV_PLACED.has(m)).map((m) => PV_TABLES.get(m) ?? '');
  const hex = randomBytes(3).toString('hex');
  const tenants: PvTenant[] = SEEDED.map(([id, state, withSchema]) => ({ id, state, ...(withSchema ? { schema: `t_${id}_${hex}` } : {}) }));
  const dispose = async (): Promise<void> => {
    try {
      await app.dispose();
    } finally {
      for (const t of tenants) if (t.schema) await execOnSharedPglite(TEST_PGLITE_INSTANCE, `DROP SCHEMA IF EXISTS "${t.schema}" CASCADE`);
      await db.dispose();
      // The columns read from a tenant schema stay on the process-wide descriptor: the next boot reads them again.
      for (const model of PV_PLACED) {
        updateModelDescriptor(model, (d) => {
          d.TableMissing = undefined;
        });
      }
    }
  };

  try {
    const orm = await db.migrate(app.container);
    const base = orm.Connections.get('pv');
    if (!(base instanceof PgliteOrmDriver)) throw new Error('no PGlite connection pv');
    for (const table of shared) await base.executeOnDb(`CREATE TABLE ${table} (${ddlOf(table)})`, [], QueryContext.Schema);
    for (const t of tenants) {
      if (t.schema) {
        await base.executeOnDb(`DROP SCHEMA IF EXISTS "${t.schema}" CASCADE`, [], QueryContext.Schema);
        await new SchemaTenantProvisioner().create(base, t.schema, t.id, TOKEN);
        for (const table of placed) await base.executeOnDb(`CREATE TABLE "${t.schema}".${table} (${ddlOf(table)})`, [], QueryContext.Schema);
      }
      await seedTenant(t.id, t.state, t.schema);
    }
    await orm.reloadTableInfo();
    if (options.columnsAtBoot !== false) await refreshPlacedColumns(tenants[0].schema ?? '');

    await sql(base, `INSERT INTO pv_users VALUES (42, 'ann@example.com'), (7, 'bob@example.com'); INSERT INTO pv_newsletters VALUES (20, 42, 'news')`);
    let visit = 0;
    for (const t of tenants.filter((x) => x.schema)) {
      await sql(base, `INSERT INTO pv_visits VALUES (${++visit}, '${t.id}', 42, '10.0.0.${visit}')`);
      if (t.state === 'deleting') continue;
      await sql(base, `INSERT INTO "${t.schema}".pv_orders VALUES (1, 42, '${t.id} street 1'); INSERT INTO "${t.schema}".pv_notes VALUES (1, 1, '${t.id} note')${models.includes(PvPick) ? `; INSERT INTO "${t.schema}".pv_picks VALUES (1, 20)` : ''}`);
    }
    await sql(base, `INSERT INTO "${tenants[0].schema}".pv_orders VALUES (2, 7, 'acme street 2')`);
    await DI.resolve(PersonalDataRegistry);

    const schemaOf = (tenant: string): string => tenants.find((t) => t.id === tenant)?.schema ?? '';
    return { app, base, tenants, dispose, rows: (table, tenant) => sql(base, `SELECT * FROM ${tenant ? `"${schemaOf(tenant)}".` : ''}${table} ORDER BY "Id"`) };
  } catch (err) {
    await dispose();
    throw err;
  }
}
