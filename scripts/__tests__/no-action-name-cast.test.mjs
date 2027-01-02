import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-action-name-cast.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-action-name-cast', rule, {
  valid: [
    "const ACTIONS = ['users.ban', 'users.delete'] as const satisfies readonly ActionName[];",
    'const input = ctx as BeforeContext<ActionName>;',
  ],
  invalid: [
    { code: 'const refusal = hookRefusalOf(err, action as ActionName);', errors: [{ messageId: 'cast' }] },
    { code: 'class A { readonly actions: readonly ActionPattern[] = Object.keys(VERBS) as ActionPattern[]; }', errors: [{ messageId: 'cast' }] },
    { code: "const actions = ['authn.registration'] as unknown as readonly ActionPattern[];", errors: [{ messageId: 'cast' }] },
  ],
});
