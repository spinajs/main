import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/dispose-before-exit.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'exit' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('dispose-before-exit', rule, {
  valid: [
    "onShutdown(() => DI.dispose(), { name: 'container' });",
    "process.once('SIGTERM', async () => { await server.stop(); await DI.dispose(); process.exit(0); });",
    "process.once('SIGTERM', () => void this.Container.dispose().finally(() => process.exit(0)));",
    "process.on('SIGTERM', () => { void Log.flushAll().finally(() => process.exit(0)); });",
    'for (const signal of SIGNALS) { process.once(signal, () => { void flushLogs().then(() => process.exit(0)); }); }',
    "process.once('SIGTERM', async () => { await server.dispose(); });",
    "process.on('message', () => process.exit(0));",
  ],
  invalid: [
    { code: "process.on('SIGTERM', () => { for (const f of activeTempFiles) unlinkSync(f); process.exit(1); });", errors },
    { code: 'for (const signal of SIGNALS) { process.once(signal, () => void server.close().finally(() => process.exit(0))); }', errors },
    { code: "process.once('SIGINT', () => DI.dispose()); process.once('SIGTERM', () => process.exit(0));", errors },
  ],
});
