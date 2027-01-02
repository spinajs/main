import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/use-logger-decorator.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('use-logger-decorator', rule, {
  valid: [
    "class A { @Logger('privacy') protected Log!: Log; }",
    "class A { @Logger('audit') protected Log!: Log; log(trail) { return this.Log.child(trail); } }",
    'class A { m() { return this.Container.resolve(Configuration); } }',
    // no-di-in-class reports it
    "class A { m() { return DI.resolve(Log, ['privacy']); } }",
  ],
  invalid: [
    { code: "class A { private log() { return this.Container.resolve(Log, ['audit-pipeline']); } }", errors: [{ messageId: 'resolved' }] },
    { code: "export const log = (container) => container.resolveOptional(LOG, ['audit']);", errors: [{ messageId: 'resolved' }] },
  ],
});
