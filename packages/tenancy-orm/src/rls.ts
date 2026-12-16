import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { DI } from '@spinajs/di';
import { extractModelDescriptor } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder, OrmDriver } from '@spinajs/orm';

import { TenantModels } from './tenant-models.js';

/** The transaction-local settings `TenantSessionSettings` sends and the tenant policy reads. */
export const TENANT_RLS_SETTINGS = Object.freeze({
  /** The tenant id of the scope; '' across tenants. */
  tenant: 'spina.tenant',
  /** 'on' across tenants; the policy honours it for members of the bypass role only. */
  all: 'spina.tenant_all',
} as const);

export const TENANT_ISOLATION_POLICY = 'spina_tenant_isolation';
export const TENANT_OPEN_POLICY = 'spina_tenant_open';

export interface TenantRlsTable {
  readonly table: string;
  readonly column: string;
  /** The model's `@Connection`, as written there. */
  readonly connection: string;
}

export interface TenantRlsOptions {
  /** The database role the all-tenants scope lets through; without it that scope sees no row of the table. */
  readonly bypassRole?: string;
}

export interface TenantRlsOutput {
  readonly up: readonly string[];
  readonly down: readonly string[];
}

type Where = IWhereBuilder<unknown>;

function isolate(where: Where, t: TenantRlsTable, options: TenantRlsOptions): void {
  // A transaction-local setting reads '' once a transaction that set it has ended, NULL before: both match no row.
  where.whereColumnIsSessionSetting(t.column, TENANT_RLS_SETTINGS.tenant);
  const role = options.bypassRole;
  if (role !== undefined) {
    where.orWhere(function () {
      this.whereSessionSetting(TENANT_RLS_SETTINGS.all, 'on').whereMemberOfRole(role);
    });
  }
}

/**
 * Under FORCE a row needs a permissive policy too. This one grants while the table has no other permissive policy (an
 * `authz:rls` one, say), in whichever order the two migrations ran.
 */
function alone(where: Where, table: string): void {
  where.whereNot(function () {
    this.wherePolicyExists(table, { permissive: true, except: [TENANT_OPEN_POLICY] });
  });
}

/** A statement as the migration runs it: without parameters. */
function statement(builder: { toDB(): ICompilerOutput }): string {
  const { expression, bindings } = builder.toDB();
  const kept = bindings?.length ?? 0;
  if (kept > 0) throw new InvalidOperation(`tenant:rls: a statement kept ${kept} bound value(s)`);
  if (!expression) throw new InvalidOperation('tenant:rls: a statement compiled to nothing');
  return expression;
}

/** The row level security of one row-mode tenant table, written by `driver`; a driver without it throws NotSupported. */
export function tenantRlsStatements(driver: OrmDriver, t: TenantRlsTable, options: TenantRlsOptions = {}): TenantRlsOutput {
  if (t.table === '' || t.column === '') {
    throw new InvalidArgument(`tenant:rls: cannot write row level security for table ${JSON.stringify(t.table)}, column ${JSON.stringify(t.column)}`);
  }
  const schema = driver.schema();
  const dropOpen = (): string => statement(schema.dropPolicy(TENANT_OPEN_POLICY, t.table).ifExists());
  const dropIsolation = (): string => statement(schema.dropPolicy(TENANT_ISOLATION_POLICY, t.table).ifExists());
  return {
    up: [
      statement(schema.rowSecurity(t.table).enable().force()),
      // The grant goes first and comes back last: without it the table shows no row, with it alone every row.
      dropOpen(),
      dropIsolation(),
      statement(
        schema.createPolicy(TENANT_ISOLATION_POLICY, t.table, (p) => {
          p.restrictive().for('ALL');
          isolate(p, t, options);
          p.withCheck(function () {
            isolate(this, t, options);
          });
        }),
      ),
      statement(
        schema.createPolicy(TENANT_OPEN_POLICY, t.table, (p) => {
          p.permissive().for('ALL');
          alone(p, t.table);
          p.withCheck(function () {
            alone(this, t.table);
          });
        }),
      ),
    ],
    // Another package's policies keep the table under row level security.
    down: [dropOpen(), dropIsolation(), statement(schema.rowSecurity(t.table).noForce().disable().whenNoPolicyLeft())],
  };
}

export function generateTenantRls(driver: OrmDriver, tables: readonly TenantRlsTable[], options: TenantRlsOptions = {}): TenantRlsOutput {
  const up: string[] = [];
  const down: string[] = [];
  for (const t of tables) {
    const out = tenantRlsStatements(driver, t, options);
    up.push(...out.up);
    down.unshift(...out.down);
  }
  return { up, down };
}

/** One entry per table and connection of a row-mode tenant model with `rls`. */
export function tenantRlsTables(): TenantRlsTable[] {
  const out = new Map<string, TenantRlsTable>();
  const models = DI.resolve(TenantModels);
  for (const model of models.rlsModels()) {
    const entry = models.of(model);
    // A schema-mode table holds one tenant and has no column to compare.
    if (entry === undefined || entry.isolation !== 'row' || !entry.rls || entry.table === '') continue;
    const connection = extractModelDescriptor(model)?.Connection ?? 'default';
    const key = JSON.stringify([connection, entry.table]);
    const seen = out.get(key);
    if (seen !== undefined && seen.column !== entry.column) {
      throw new InvalidArgument(`tenant:rls: table ${entry.table} on connection ${connection} is mapped with two tenant columns, ${seen.column} and ${entry.column}`);
    }
    out.set(key, { table: entry.table, column: entry.column, connection });
  }
  return [...out.values()];
}

/** The migration file for `output`: a class `className` on `connection`. */
export function tenantRlsMigrationSource(output: TenantRlsOutput, className: string, connection: string): string {
  const list = (statements: readonly string[]): string => statements.map((s) => `  ${JSON.stringify(s)},`).join('\n');
  return [
    '// Generated by `spinajs tenant:rls`. Regenerate it after a tenant model changes instead of editing it.',
    "import { Migration, OrmMigration } from '@spinajs/orm';",
    "import type { OrmDriver } from '@spinajs/orm';",
    '',
    `const UP = [\n${list(output.up)}\n];`,
    '',
    `const DOWN = [\n${list(output.down)}\n];`,
    '',
    `@Migration(${JSON.stringify(connection)})`,
    `export class ${className} extends OrmMigration {`,
    '  public async up(connection: OrmDriver): Promise<void> {',
    '    for (const sql of UP) await connection.schema().raw(sql);',
    '  }',
    '',
    '  public async down(connection: OrmDriver): Promise<void> {',
    '    for (const sql of DOWN) await connection.schema().raw(sql);',
    '  }',
    '}',
    '',
  ].join('\n');
}
