import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/optional-message-constructor.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('optional-message-constructor', rule, {
  valid: [
    '@Event() class UserCreated extends UserEvent { constructor(user?: User, roles: readonly string[] = []) { super(user); } }',
    // consume() never builds an abstract class
    'abstract class ImportEvent extends QueueEvent { constructor(name: string) { super(); } }',
    'class Mailer { constructor(host: string) {} }',
  ],
  invalid: [
    { code: '@Event() class UserLoginFailed extends UserEvent { constructor(user: User, public Error: Error) { super(user); } }', errors: [{ messageId: 'required' }, { messageId: 'required' }] },
    { code: 'class RenderJob extends QueueJob { constructor(input: string, lang?: string) { super(); } }', errors: [{ messageId: 'required' }] },
  ],
});
