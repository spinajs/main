import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-config-check-function.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-config-check-function', rule, {
  valid: [
    // the options of a call are no configuration
    'function checkOptions(options) {}',
    'const assertionOptions = (o) => o;',
    'this.checkConfig();',
  ],
  invalid: [
    { code: 'export function checkThrottleParams(params: ThrottleParams): void {}', errors: [{ messageId: 'check', data: { name: 'checkThrottleParams' } }] },
    { code: 'const validateCacheConfig = (config) => {};', errors: [{ messageId: 'check', data: { name: 'validateCacheConfig' } }] },
  ],
});
