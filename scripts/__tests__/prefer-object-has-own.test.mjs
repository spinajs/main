import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/prefer-object-has-own.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'hasOwn' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('prefer-object-has-own', rule, {
  valid: ['Object.hasOwn(headers, name);', 'model.hasOwnProperty.call(row, name);'],
  invalid: [
    { code: 'const known = Object.prototype.hasOwnProperty.call(priorities, r.code);', output: 'const known = Object.hasOwn(priorities, r.code);', errors },
    { code: 'const own = {}.hasOwnProperty.call(row, name);', output: 'const own = Object.hasOwn(row, name);', errors },
  ],
});
