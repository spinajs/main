import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/down-undoes-up.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const migration = (body) => `@Migration('default') export class Orders_2026_01_01_00_00_00 extends OrmMigration { ${body} }`;
const up = "public async up(connection: OrmDriver) { await connection.schema().createTable('orders', (table) => {}); await connection.schema().createTable(ITEMS, (table) => {}); }";

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('down-undoes-up', rule, {
  valid: [
    migration(`${up} public async down(connection: OrmDriver) { await connection.schema().dropTable(ITEMS).ifExists(); await connection.schema().dropTable('orders'); }`),
    migration(`${up} public async down(connection: OrmDriver) { for (const table of TABLES) await connection.schema().dropTable(table); }`),
    migration(`${up} public down() { return Promise.reject(new NotSupported('Orders migration cannot be undone: the old rows are gone')); }`),
    migration("public async up(connection: OrmDriver) { await connection.index().table(TABLE).name(INDEX).drop(); }\n// The plain index is also what AuthnTokenRotation leaves, so there is nothing to undo.\npublic async down() {}"),
    // Both are inherited, or this is a base class of migrations.
    "@Migration('default') export class OrmHistory_2026_11_16_00_00_00 extends AuditTrailTableMigration { protected override table() { return 'history'; } }",
    'export abstract class TableMigration extends OrmMigration { public async up() { await this.create(); } public async down() {} }',
  ],
  invalid: [
    { code: migration(`${up} public async down(_connection: OrmDriver) {}`), errors: [{ messageId: 'empty' }] },
    { code: migration(`${up}\n/** Undoes up(). */\npublic async down(connection: OrmDriver) {\n// TODO: await connection.schema().dropTable('table_name');\n}`), errors: [{ messageId: 'empty' }] },
    { code: migration(`${up} public async down(connection: OrmDriver) { await connection.schema().dropTable('orders'); }`), errors: [{ messageId: 'kept', data: { table: 'ITEMS' } }] },
    {
      code: "@Migration(AUTHZ_CONNECTION) export class AuthzStateTrail_2026_11_25_01_00_00 extends AuditTrailTableMigration { public override async up(connection: OrmDriver) { if (!(await holdsTable(connection, this.table()))) await super.up(connection); } }",
      errors: [{ messageId: 'missing' }],
    },
  ],
});
