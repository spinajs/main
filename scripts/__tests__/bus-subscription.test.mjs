import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/bus-subscription.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const withBus = (code) => `import { MessageBus } from '@spinajs/message-bus'; ${code}`;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('bus-subscription', rule, {
  valid: [
    withBus('class A { resolve() { this.leave = this.Bus.subscribe(({ tags }) => this.drop(tags), () => this.clear()); } dispose() { this.leave(); } }'),
    withBus('class A { constructor(bus) { this.unsubscribe = this.keys && bus ? bus.subscribe(hear, () => this.evict([ALL])) : undefined; } dispose() { this.unsubscribe?.(); } }'),
    withBus('const follow = (bus: MessageBus) => bus.subscribe(hear, clear);'),
    // Another subscribe(): a queue channel.
    'client.subscribe(channel, async (m) => void received.push(m));',
  ],
  invalid: [
    { code: withBus('class A { async resolve() { this.Bus.subscribe(({ tags }) => this.receive(tags), () => this.deliver({})); } }'), errors: [{ messageId: 'dropped' }] },
    { code: withBus('class A { subscribe() { this.joined ??= this.Bus.subscribe(this.onMessage, this.onGap); } }'), errors: [{ messageId: 'dropped' }] },
    { code: withBus('class A { resolve() { this.leave = this.Bus.subscribe(({ tags }) => this.record(tags), () => undefined); } dispose() { this.leave(); } }'), errors: [{ messageId: 'gap' }] },
    { code: withBus('const follow = (bus: MessageBus) => bus.subscribe(hear, () => {});'), errors: [{ messageId: 'gap' }] },
  ],
});
