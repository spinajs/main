import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-dialect-check.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const engine = { messageId: 'engine' };
const catalog = { messageId: 'catalog' };

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-dialect-check', rule, {
  valid: [
    'if (connection.supportedFeatures().tableIndexes === true) await connection.schema().tableIndexes(TABLE);',
    'const sql = driver.Container.resolve(SqlExpressions).castToText(column);',
    // A name in a setting or a message checks nothing.
    "const connection = { Driver: 'orm-driver-sqlite', Filename: ':memory:' };",
    "throw new Error('use mysql or postgres');",
    "if (kind === 'memory') start();",
  ],
  invalid: [
    { code: "const onMySql = sqlDialectOf(connection.constructor)?.grammar === 'MySQL';", errors: [engine, engine] },
    { code: "if (driver.Options.Driver !== 'orm-driver-postgres') return;", errors: [engine] },
    { code: "switch (grammar) { case 'MSSQL': break; }", errors: [engine] },
    { code: "if (['postgresql', 'pglite'].includes(dialect)) lock();", errors: [engine, engine] },
    { code: "connection.select().from('COLLATIONS').database('information_schema');", errors: [catalog] },
    { code: "connection.select().from('pg_index').columns(['indisvalid']);", errors: [catalog] },
    { code: 'const query = `SELECT name FROM sqlite_master WHERE name = ?`;', errors: [catalog] },
  ],
});
