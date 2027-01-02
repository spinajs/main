import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-optional-logger.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'optional' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-optional-logger', rule, {
  valid: [
    "class A { @Logger('telemetry') protected Log!: Log; m(err) { this.Log.warn(err, 'failed'); } }",
    // not from @Logger: it can be empty
    "class A { protected log?: Log; m() { this.log?.warn('failed'); } }",
    "class A { @Logger('telemetry') protected Log!: Log; m() { this.Cache?.clear(); } }",
  ],
  invalid: [
    {
      code: "class A { @Logger('telemetry') protected Log!: Log; m(err) { this.Log?.warn(err as Error, 'telemetry onBefore failed'); } }",
      output: "class A { @Logger('telemetry') protected Log!: Log; m(err) { this.Log.warn(err as Error, 'telemetry onBefore failed'); } }",
      errors,
    },
    {
      code: "class A { @Logger('csrf') protected Log!: Log; m() { this.Log?.warn?.('deprecated'); } }",
      output: "class A { @Logger('csrf') protected Log!: Log; m() { this.Log.warn?.('deprecated'); } }",
      errors,
    },
    {
      code: "class A { @Logger('http') protected Log?: Log; }",
      output: "class A { @Logger('http') protected Log!: Log; }",
      errors,
    },
  ],
});
