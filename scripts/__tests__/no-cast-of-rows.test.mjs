import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-cast-of-rows.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'cast' }];
const inAsync = (code) => `async function f() { ${code} }`;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-cast-of-rows', rule, {
  valid: [
    inAsync('return await this.Driver.select<SourceRow[]>().from(SOURCES_TABLE);'),
    inAsync('return (await readFile(path)) as Buffer;'),
    // no-double-cast reports it.
    inAsync("const rows = (await driver.select().from(AUDIT_TABLE).groupBy('resource')) as unknown as Row[];"),
    // A model query.
    inAsync("return (await Team.query().where('parent_id', team.id)) as Team[];"),
  ],
  invalid: [
    { code: inAsync('return (await this.Driver.select().from(SOURCES_TABLE)) as SourceRow[];'), errors },
    { code: inAsync("const row = (await this.connection().select().from(USERS_TABLE).columns(['Id']).where({ Uuid: uuid }).first()) as { Id: number } | undefined;"), errors },
    { code: inAsync("for (const row of (await driver.select().from(table).columns(['id'])) as Record<string, unknown>[]) use(row);"), errors },
  ],
});
