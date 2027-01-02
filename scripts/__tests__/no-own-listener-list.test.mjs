import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-own-listener-list.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-own-listener-list', rule, {
  valid: [
    "class A { private readonly listeners = new ListenerSet<BusMessage>((error) => this.Log.error({ error }, 'a listener failed')); }",
    // An injected list, and lists of records and of waiting calls.
    'class A { @Autoinject(AuthnListener) private readonly Listeners: AuthnListener[]; @Autoinject(AuthnListener) protected readonly listeners: AuthnListener[]; }',
    'class A { private listeners: Array<[string, (...args: unknown[]) => void]> = []; }',
    'class A { private readonly _queue: (() => void)[] = []; }',
  ],
  invalid: [
    { code: 'class RunEventHub { protected emitter = new EventEmitter().setMaxListeners(0); }', errors: [{ messageId: 'list' }] },
    { code: 'class PriceFeed extends EventEmitter {}', errors: [{ messageId: 'list' }] },
    { code: 'class A { protected drainListeners = new WeakMap<Socket, Set<() => void>>(); }', errors: [{ messageId: 'list' }] },
    { code: 'class A { private readonly _onClose: Array<() => void> = []; }', errors: [{ messageId: 'list' }] },
    { code: 'class A { protected readonly listeners: readonly DuplicateListener[] = []; }', errors: [{ messageId: 'list' }] },
  ],
});
