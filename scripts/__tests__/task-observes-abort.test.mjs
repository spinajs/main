import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/task-observes-abort.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('task-observes-abort', rule, {
  valid: [
    'class UploadSweepTask extends ScheduledTask { async execute(ctx: RunContext) { return this.Sweeper.sweep({ signal: ctx.signal }); } }',
    "class SchedulerRetentionTask extends ScheduledTask { async execute(ctx: RunContext) { return ctx.step('purge', () => this.Retention.purge()); } }",
    'class ExportTask extends ScheduledTask { async execute({ signal }: RunContext) { await exportAll(signal); } }',
    'class ExportTask extends ScheduledTask { async execute(ctx: RunContext) { await exportAll(ctx); } }',
    // the schedule emits a job, so there is no body to stop
    "@Schedule('nightly', { emit: NightlyJob }) class NightlyTask extends ScheduledTask {}",
    'class RenderPdfJob extends QueueJob { async execute() { await render(); } }',
  ],
  invalid: [
    { code: "@Schedule('audit.seal', {}) class AuditSealTask extends ScheduledTask { async execute(ctx: RunContext) { const out = await sealAudit(); ctx.result(out); } }", errors: [{ messageId: 'signal' }] },
    { code: "class PrivacyRetentionTask extends ScheduledTask { execute(ctx: Pick<RunContext, 'result'>) { return scheduledRetention(ctx, 'global'); } }", errors: [{ messageId: 'signal' }] },
    { code: 'class PruneTask extends ScheduledTask { async execute() { await prune(); /* no signal */ } }', errors: [{ messageId: 'signal' }] },
  ],
});
