import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-module-state.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-module-state', rule, {
  valid: [
    'class A { private readonly compiled = new WeakMap<object, Fn>(); }',
    // fixed values
    "const KINDS = new Set(['a', 'b']); const LIMIT = 5;",
    'function f() { let count = 0; const seen = new Set(); return [count, seen]; }',
  ],
  invalid: [
    { code: 'let ajv: AjvLike | undefined;', errors: [{ messageId: 'state' }] },
    { code: 'const compiled = new WeakMap<object, Fn>();', errors: [{ messageId: 'state' }] },
    { code: 'export const cache = new Map();', errors: [{ messageId: 'state' }] },
  ],
});
