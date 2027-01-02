import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-double-cast.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-double-cast', rule, {
  valid: [
    'const a = value as Options;',
    'const a: unknown = value;',
    'const a = value as unknown;',
  ],
  invalid: [
    { code: 'const r = reg as unknown as Record<string, unknown>;', errors: [{ messageId: 'cast' }] },
  ],
});
