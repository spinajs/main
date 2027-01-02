import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-floating-query.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'floating' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-floating-query', rule, {
  valid: [
    'async function f() { await RunModel.destroy(id); }',
    'const remove = (id) => RunModel.destroy(id);',
    "const query = RunModel.update({ Status: 'dead' });",
    // A condition added to a builder somebody holds, and awaits later.
    "query.where('source', source);",
    'query.update(values).whereIn(pk, chunk);',
    "deleteQuery.from('run').where('Id', 1);",
    // `then` and `execute` send the query.
    "void RunModel.update({ Status: 'dead' }).where('Id', runId).then(() => stream(res));",
    "void driver.update().in('team_invitations').increment('uses').where('id', id).execute();",
    // No query at all.
    'this.Socket.destroy();',
    "createHash('sha256').update(text);",
    'Promise.all(jobs);',
  ],
  invalid: [
    { code: 'RunModel.destroy(1);', errors },
    { code: 'void RunModel.destroy(2);', errors },
    { code: "RunModel.update({ Status: 'dead' }).where('Id', 1);", errors },
    { code: "driver.del().from('run').where('Id', 1);", errors },
    { code: "this.Driver.insert().into('run').values(rows);", errors },
  ],
});
