import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/span-attribute-constants.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('span-attribute-constants', rule, {
  valid: [
    'span.setAttribute(SpinaAttr.QueueRedelivery, true);',
    "span.setAttribute('db.response.returned_rows', returned);",
    // tenancy-orm/src/rls.ts: a Postgres setting
    "export const TENANT_SETTING = 'spina.tenant';",
  ],
  invalid: [
    { code: "const attributes = { 'spina.authz.domain': r.domain };", errors: [{ messageId: 'literal', data: { name: 'spina.authz.domain' } }] },
    { code: "span.setAttribute('spina.queue.redelivery', true);", errors: [{ messageId: 'literal' }] },
  ],
});
