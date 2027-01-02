import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-logger-wrapper.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'wrapper' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-logger-wrapper', rule, {
  valid: [
    "class A { @Logger('privacy') protected Log!: Log; m(err) { this.Log.warn(err, 'failed'); } }",
    'class ElectronRendererLogger extends Log { public child(_name: string): Log { throw new Error(); } }',
    "const write = (...args) => console.error('cleanup failed:', ...args);",
    'const show = (...args) => this.Notifications.error(...args);',
    "type Options = Pick<UploadOptions, 'limit'>;",
  ],
  invalid: [
    { code: 'class A { protected get log(): Log { return this.logger; } }', errors },
    { code: 'const sealLog = (): Log => cached;', errors },
    { code: "function tell(event: PrivacyEvent, log: Pick<Log, 'warn'>) {}", errors },
    { code: "const deps = { log: { warn: (...args) => this.Log?.warn(...(args as Parameters<Log['warn']>)) } };", errors },
    { code: "const log = { warn: (...args) => DI.resolve<Log>(Log, ['authn-local']).warn(...args) };", errors },
    { code: "class A { protected log(): Pick<Log, 'error'> { return this.logger; } }", errors },
  ],
});
