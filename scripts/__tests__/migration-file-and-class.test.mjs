import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/migration-file-and-class.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const teams = "@Migration('default') export class Teams_2026_10_14_00_00_00 extends OrmMigration {}";
const folder = 'packages/teams/src/migrations';

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('migration-file-and-class', rule, {
  valid: [
    { filename: `${folder}/Teams_2026_10_14_00_00_00.ts`, code: teams },
    { filename: 'packages/authz-orm/src/migrations/audit/AuthzAudit_2026_10_01_00_00_00.ts', code: '@Migration(AUDIT_CONNECTION) export class AuthzAudit_2026_10_01_00_00_00 extends OrmMigration {}' },
    { filename: `${folder}/Teams_2026_10_14_00_00_00.dev.ts`, code: teams },
    { filename: `${folder}/index.ts`, code: "export * from './Teams_2026_10_14_00_00_00.js';" },
    // Base classes that an application subclasses with its connection and a date.
    { filename: 'packages/queue/src/outbox/migration.ts', code: 'export class QueueOutboxMigration extends OrmMigration {}' },
    { filename: `${folder}/TableMigration.ts`, code: 'export abstract class TableMigration extends OrmMigration {}' },
  ],
  invalid: [
    { filename: 'packages/teams/src/migration.ts', code: teams, errors: [{ messageId: 'folder' }, { messageId: 'file' }] },
    { filename: `${folder}/Teams_2026_10_14_00_00_00.ts`, code: `${teams} ${teams.replace('Teams', 'Members')}`, errors: [{ messageId: 'file', data: { name: 'Members_2026_10_14_00_00_00' } }] },
    { filename: `${folder}/Teams.ts`, code: "@Migration('default') export class Teams extends OrmMigration {}", errors: [{ messageId: 'name' }] },
    { filename: `${folder}/Teams_2026_10_14_00_00_00.ts`, code: 'export class Teams_2026_10_14_00_00_00 extends OrmMigration {}', errors: [{ messageId: 'decorator' }] },
    { filename: `${folder}/Teams.ts`, code: 'export class Teams extends OrmMigration {}', errors: [{ messageId: 'decorator' }, { messageId: 'name' }] },
  ],
});
