import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/rows-affected.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'byHand' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('rows-affected', rule, {
  valid: [
    "import { rowsAffected } from '@spinajs/orm'; if (rowsAffected(result) === 0) throw notFound(id);",
    // Makes a result, reads none.
    'const result = { RowsAffected: 0, LastInsertId: 0 };',
  ],
  invalid: [
    {
      code: "import { Orm } from '@spinajs/orm'; const won = result.RowsAffected === 1;",
      output: "import { Orm, rowsAffected } from '@spinajs/orm'; const won = rowsAffected(result) === 1;",
      errors,
    },
    {
      code: "import { rowsAffected } from '@spinajs/orm'; async function f() { return (await q).RowsAffected > 0; }",
      output: "import { rowsAffected } from '@spinajs/orm'; async function f() { return rowsAffected(await q) > 0; }",
      errors,
    },
    // An unknown count answers otherwise after the change, so a person decides.
    { code: "import { Orm } from '@spinajs/orm'; if (result.RowsAffected === 0) throw notFound(id);", output: null, errors },
    { code: "import { Orm } from '@spinajs/orm'; const f = () => result.RowsAffected;", output: null, errors },
    { code: "import { Orm } from '@spinajs/orm'; async function f() { const { RowsAffected } = await q; return RowsAffected === 1; }", output: null, errors },
    // Nothing says that the package may import the helper.
    { code: "import type { OrmDriver } from '@spinajs/orm'; const won = r.RowsAffected === 1;", output: null, errors },
    { code: 'const won = r.RowsAffected === 1;', output: null, errors },
  ],
});
