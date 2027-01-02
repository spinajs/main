import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/schedule-reason.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('schedule-reason', rule, {
  valid: [
    "@Schedule('email-verification.list-sync', { every: '24h' }) @SystemTask('refreshes the shared domain lists') class EmailDomainListSyncTask extends ScheduledTask {}",
    'abstract class TenantTask extends ScheduledTask {}',
  ],
  invalid: [
    { code: "@Schedule('audit.seal', { every: '60s' }) class AuditSealTask extends ScheduledTask {}", errors: [{ messageId: 'reason' }] },
    // a built-in schedule is registered by a function, without a decorator
    { code: 'class IdempotencySweepTask extends ScheduledTask {}', errors: [{ messageId: 'reason' }] },
  ],
});
