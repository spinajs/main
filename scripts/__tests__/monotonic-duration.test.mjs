import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/monotonic-duration.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'duration' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('monotonic-duration', rule, {
  valid: [
    'const started = performance.now(); observe(performance.now() - started);',
    'const limit = new Deadline(this.CopyTimeout); while (!limit.expired) await poll();',
    // migration-lock.ts: the other time was written by another host
    'if (Date.now() - holder.since.getTime() > request.staleAfter) await this.steal(request, holder);',
    'if (Date.now() - found.entry.storedAt > ttlMs) refresh();',
    'if (DateTime.now().toMillis() - row.started_at > maxAgeMs) await expire(row);',
    'const row = { expires_at: Date.now() + ttlSeconds * 1000 };',
    'this.emit({ name, durationMs, startedAt: Date.now() });',
    'const maxAge = expiration.diff(DateTime.now());',
  ],
  invalid: [
    { code: 'if (Date.now() - this.openedAt < this.breakDuration.totalMilliseconds) throw new BrokenCircuitException();', errors },
    { code: 'const ms = Date.now() - storage.responseStart.getTime();', errors },
    { code: 'const t0 = Date.now(); await check.check(); report(Date.now() - t0);', errors },
    { code: 'const now = Date.now(); const progress = { elapsedMs: now - this.startedAt };', errors },
    { code: 'let downSince; downSince ??= Date.now(); if (Date.now() - downSince >= maxDownMs) throw new Error();', errors },
    { code: 'const start = DateTime.now(); if (DateTime.now().diff(start).milliseconds >= timeout) resolve(false);', errors },
    { code: 'const deadline = Date.now() + this.CopyTimeout;', errors },
    { code: 'const limits = { batchSize, stopAt: Date.now() + budgetMs };', errors },
    { code: 'this.deadlineAt = Date.now() + this.timeoutMs;', errors },
  ],
});
