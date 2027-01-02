import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-di-in-function.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-di-in-function', rule, {
  valid: [
    // a value of the running call
    'function principal() { return DI.resolve(AsyncLocalStorage).getStore(); }',
    // classes have a rule of their own
    'class A { run() { return DI.resolve(Clock); } }',
    // registration, no lookup
    'function setup() { DI.register(Clock).asSelf(); }',
  ],
  invalid: [
    { code: "export function pendingSessionKey(ctx) { return keyOf(ctx, DI.get(Configuration)?.get('http.cookie.secret')); }", errors: [{ messageId: 'resolve' }] },
    { code: "const log = () => DI.resolve(Log, ['http']);", errors: [{ messageId: 'resolve' }] },
  ],
});
