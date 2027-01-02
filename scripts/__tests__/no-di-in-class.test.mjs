import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-di-in-class.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-di-in-class', rule, {
  valid: [
    'class A { @Autoinject(PasswordService) protected Passwords: PasswordService; }',
    // the container that built the object
    'class A { async run() { return this.Container.resolve(PasswordService); } }',
    // a value of the running call
    'class A { now() { return DI.get(AsyncLocalStorage)?.getStore(); } }',
  ],
  invalid: [
    { code: 'class AuthnMailJob { async execute() { return deliveryOf(await DI.resolve(PasswordService)); } }', errors: [{ messageId: 'resolve' }] },
    { code: 'class A { protected orm = DI.get(Orm); }', errors: [{ messageId: 'resolve' }] },
    // the same container under its other name
    { code: 'class TokenSessionEnder { async onSessionEnd() { const issuer = await DI.RootContainer.resolveOptional(SessionIssuer); } }', errors: [{ messageId: 'resolve' }] },
  ],
});
