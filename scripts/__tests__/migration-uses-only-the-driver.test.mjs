import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/migration-uses-only-the-driver.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const migration = (imports, body, base = 'OrmMigration') => `${imports} @Migration('default') export class Orders_2026_01_01_00_00_00 extends ${base} { ${body} }`;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('migration-uses-only-the-driver', rule, {
  valid: [
    migration("import { NotSupported } from '@spinajs/exceptions'; import { Migration, OrmMigration } from '@spinajs/orm';", "public down() { return Promise.reject(new NotSupported('no')); }"),
    migration("import { UPLOAD_PARTS_TABLE } from '../constants.js';", 'public async up(connection: OrmDriver) { await connection.schema().createTable(UPLOAD_PARTS_TABLE, (table) => {}); }'),
    migration("import { AuditTrailTableMigration } from '@spinajs/audit-orm'; import { type Trail, Kind } from '../trail.js';", 'protected trail: Trail; protected kind: Kind;', 'AuditTrailTableMigration'),
    // Not part of the schema change: data(), a notice after the commit, the class of an error.
    migration("import { Order } from '../models/Order.js';", 'public override async data() { await Order.insert(new Order()); }'),
    migration("import { CacheTagLog } from '../tag-log.js';", 'public async up(connection: OrmDriver) { await connection.Transactions.afterCommit(() => connection.Container.get(CacheTagLog)?.created()); }'),
    migration("import { AuthzConfigError } from '@spinajs/authz';", "public async up() { throw new AuthzConfigError('duplicate'); }"),
    "import { trailConfig } from '@spinajs/audit'; export class Trails { public table() { return trailConfig('x').table; } }",
  ],
  invalid: [
    {
      code: migration("import { CHANGE_LOG_TABLE, CHANGE_LOG_WIDTHS } from '../changelog/table.js';", "public async up(connection: OrmDriver) { await connection.schema().createTable(CHANGE_LOG_TABLE, (table) => { table.string('kind', CHANGE_LOG_WIDTHS.kind); }); }"),
      errors: [{ messageId: 'import', data: { name: 'CHANGE_LOG_WIDTHS' } }],
    },
    { code: migration("import { trailConfig } from '@spinajs/audit';", "protected override table() { return trailConfig('history').table; }"), errors: [{ messageId: 'import' }] },
    { code: migration("import { Order } from '../models/Order.js';", 'public async up() { await Order.insert(new Order()); }'), errors: [{ messageId: 'import' }] },
    // Also through a function of the file.
    { code: migration("import { DI } from '@spinajs/di'; const isDefault = (connection) => DI.get(Orm) === connection;", 'public async up(connection: OrmDriver) { if (!isDefault(connection)) return; }'), errors: [{ messageId: 'import' }] },
  ],
});
