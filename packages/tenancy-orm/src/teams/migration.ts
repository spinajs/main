import { NotSupported } from '@spinajs/exceptions';
import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { grammarOf } from '../session.js';

const TEAM_COLUMNS = ['id', 'parent_id', 'slug', 'name', 'description', 'archived_at', 'deleted_at', 'created_by', 'created_at', 'updated_at'];
const OTHER_TABLES = ['groups', 'team_invitations', 'team_invitation_uses'];

// The constraint name sql server generated for the column UNIQUE of teams.slug is looked up, then dropped.
const MSSQL_DROP_SLUG_UNIQUE = `DECLARE @name sysname = (SELECT kc.name FROM sys.key_constraints kc
  JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
  JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
  WHERE kc.parent_object_id = OBJECT_ID('teams') AND kc.type = 'UQ' AND c.name = 'slug');
IF @name IS NULL THROW 50000, 'TeamsTenancy migration: teams.slug has no unique constraint to drop', 1;
EXEC('ALTER TABLE teams DROP CONSTRAINT ' + QUOTENAME(@name));`;

function dropSlugUnique(grammar: string | undefined): string {
  switch (grammar) {
    case 'PostgresQL':
      return 'ALTER TABLE "teams" DROP CONSTRAINT "teams_slug_key"';
    case 'MySQL':
      return 'ALTER TABLE `teams` DROP INDEX `slug`';
    case 'TransactSQL':
      return MSSQL_DROP_SLUG_UNIQUE;
    default:
      throw new NotSupported(`TeamsTenancy migration: no statement drops the unique slug of teams on the SQL dialect ${String(grammar)}`);
  }
}

// The rebuild copies the columns and indexes @spinajs/teams creates; anything an app added to teams would be dropped
// with the old table. orm-sqlite's modifyByRebuild keeps a column's UNIQUE, so it cannot drop the one of slug.
async function refuseUnknownTeamsSchema(connection: OrmDriver): Promise<void> {
  const columns = ((await connection.tableInfo('teams')) ?? []).map((c) => c.Name).filter((name) => !TEAM_COLUMNS.includes(name));
  const indexes = ((await connection.tableIndexes?.('teams')) ?? []).map((i) => i.name).filter((name) => name !== 'teams_parent' && !name.startsWith('sqlite_autoindex_teams_'));
  // The rename of the new table re-parses every view and trigger of the schema: one that names teams fails it, since
  // teams is dropped by then.
  const dependents = (await connection.select<{ name: string; type: string; tbl_name: string; sql: string | null }[]>().from('sqlite_master').whereIn('type', ['view', 'trigger']))
    .filter((d) => d.tbl_name === 'teams' || /\bteams\b/i.test(d.sql ?? ''))
    .map((d) => `${d.type} ${d.name}`);
  const unknown = [...columns.map((c) => `column ${c}`), ...indexes.map((i) => `index ${i}`), ...dependents];
  if (unknown.length > 0) {
    throw new NotSupported(`TeamsTenancy migration rebuilds teams on sqlite with the columns and indexes of @spinajs/teams only, and would drop its ${unknown.join(', ')}: move them off teams, or rebuild teams by hand`);
  }
}

// sqlite cannot drop the UNIQUE of a column: the table is created again without it, its documented way.
async function rebuildTeamsOnSqlite(connection: OrmDriver): Promise<void> {
  await refuseUnknownTeamsSchema(connection);
  await connection.schema().createTable('teams__tenancy', (table) => {
    table.string('id', 36).notNull().primaryKey();
    table.string('tenant_id', 64);
    table.string('parent_id', 36);
    table.string('slug', 64).notNull();
    table.string('name', 128).notNull();
    table.text('description');
    table.dateTime('archived_at');
    table.dateTime('deleted_at');
    table.string('created_by', 100);
    table.dateTime('created_at').notNull();
    table.dateTime('updated_at').notNull();
    table.foreignKey('parent_id').references('teams', 'id');
  });
  const columns = TEAM_COLUMNS.join(', ');
  await connection.schema().raw(`INSERT INTO teams__tenancy (${columns}) SELECT ${columns} FROM teams`);
  await connection.schema().dropTable('teams');
  await connection.schema().alterTable('teams__tenancy', (table) => {
    table.rename('teams');
  });
  await connection.index().table('teams').name('teams_parent').columns(['parent_id']);
}

async function addTenantColumns(connection: OrmDriver, grammar: string | undefined): Promise<void> {
  if (grammar === 'Sqlite') {
    await rebuildTeamsOnSqlite(connection);
  } else {
    await connection.schema().alterTable('teams', (table) => {
      table.string('tenant_id', 64);
    });
    await connection.schema().raw(dropSlugUnique(grammar));
  }
  for (const name of OTHER_TABLES) {
    await connection.schema().alterTable(name, (table) => {
      table.string('tenant_id', 64);
    });
    await connection.index().table(name).name(`${name}_tenant`).columns(['tenant_id']);
  }
  await connection.index().unique().table('teams').name('teams_tenant_slug').columns(['tenant_id', 'slug']);
}

/**
 * Teams inside tenants: a tenant column on the four team tables, nullable because teams writes instances and the
 * tenancy middleware fills the column on every insert; a slug unique per tenant instead of globally.
 */
@Migration('default')
export class TeamsTenancy_2026_12_01_00_00_00 extends OrmMigration {
  // SQLite ignores PRAGMA foreign_keys inside a transaction, so a wrapping migration transaction would drop teams
  // with its foreign keys still enforced; up() opens its own transaction and sets the pragma outside it.
  public transaction = false;

  public async up(connection: OrmDriver): Promise<void> {
    const grammar = grammarOf(connection);
    const enforced = grammar === 'Sqlite' && (await connection.foreignKeysEnforced?.()) === true;
    if (enforced) await connection.schema().raw('PRAGMA foreign_keys = OFF');
    try {
      await connection.transaction(() => addTenantColumns(connection, grammar));
    } finally {
      if (enforced) await connection.schema().raw('PRAGMA foreign_keys = ON');
    }
  }

  public down(): Promise<void> {
    return Promise.reject(new NotSupported('TeamsTenancy migration cannot be undone: two tenants may hold the same team slug'));
  }
}
