import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/require-handler-access.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('require-handler-access', rule, {
  valid: [
    "@Job({ runAs: 'initiator', access: 'reports:render' }) class RenderPdfJob extends QueueJob {}",
    "@Job({ runAs: 'system' }) @SystemTask('sends the mails of every tenant') class DigestJob extends QueueJob {}",
    '@Event() class EmailSent extends QueueEvent {}',
  ],
  invalid: [
    { code: '@Job() class RenderPdfJob extends QueueJob {}', errors: [{ messageId: 'undeclaredJob' }] },
    { code: "@Job({ runAs: 'initiator' }) class EmailSend extends QueueJob {}", errors: [{ messageId: 'undeclaredJob' }] },
  ],
});
