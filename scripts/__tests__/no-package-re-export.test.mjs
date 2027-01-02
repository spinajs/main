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
    "import { isThenable } from '@spinajs/util'; const run = (v) => isThenable(v); export { run };",
    "import { isThenable } from './own.js'; export { isThenable };",
    // a type of its own domain
    "import type { Ref } from '@spinajs/principal'; export type OwnerRef = Ref;",
  ],
  invalid: [
    { code: "export { throttleIp } from '@spinajs/util';", errors: [{ messageId: 'reExport', data: { source: '@spinajs/util' } }] },
    { code: "export * from '@spinajs/log-common';", errors: [{ messageId: 'reExport', data: { source: '@spinajs/log-common' } }] },
    { code: "import { isThenable } from '@spinajs/util'; export { isThenable };", errors: [{ messageId: 'reExport', data: { source: '@spinajs/util' } }] },
    { code: "import { ACCESS_SLOT } from '@spinajs/http'; export const TELEMETRY_ACCESS_SLOT = ACCESS_SLOT;", errors: [{ messageId: 'reExport', data: { source: '@spinajs/http' } }] },
  ],
});
