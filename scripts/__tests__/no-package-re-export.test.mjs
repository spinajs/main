import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-package-re-export.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-package-re-export', rule, {
  valid: [
    "export * from './service.js';",
    "import { throttleIp } from '@spinajs/util'; export const key = throttleIp('::1');",
  ],
  invalid: [
    { code: "export { throttleIp } from '@spinajs/util';", errors: [{ messageId: 'reExport', data: { source: '@spinajs/util' } }] },
    { code: "export * from '@spinajs/log-common';", errors: [{ messageId: 'reExport', data: { source: '@spinajs/log-common' } }] },
  ],
});
