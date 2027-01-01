import assert from 'node:assert/strict';
import 'mocha';
import { InvalidOperation } from '@spinajs/exceptions';
import { createTestApp } from '@spinajs/testing';
import sinon from 'sinon';

import { AuthnAudit, AuthnEventListener } from '../../src/index.js';
import type { AuthnEvent, AuthnEventType } from '../../src/index.js';
import { UncheckedConfiguration } from '../behaviour/harness.js';
import { useRecordedLog } from '../support/recorded-log.js';
import { useAudited } from './audited.js';

const AT = new Date('2026-10-03T10:00:00Z');
const IP = '203.0.113.7';
const TIMEOUT_MS = 2000;

const never = (): Promise<void> => new Promise(() => undefined);
const event = (type: AuthnEventType, outcome: AuthnEvent['outcome'] = 'success'): AuthnEvent => ({ type, outcome, at: AT, identity: { type: 'user', id: 'u-1' }, ip: IP, strategy: 'local' });

/** Records what it gets, then answers with `answer`. */
class Listening extends AuthnEventListener {
  readonly seen: AuthnEvent[] = [];

  constructor(private readonly answer: (e: AuthnEvent) => Promise<void> = () => Promise.resolve()) {
    super();
  }

  on(e: AuthnEvent): Promise<void> {
    this.seen.push(e);
    return this.answer(e);
  }
}

class Rejecting extends Listening {
  constructor() {
    super((e) => Promise.reject(new Error(`db down for ${e.ip} hunter2`)));
  }
}

class Throwing extends Listening {
  constructor() {
    super((e) => {
      throw new TypeError(`sync failure ${e.ip}`);
    });
  }
}

class Buffering extends AuthnEventListener {
  readonly calls: string[] = [];

  constructor(private readonly store: () => Promise<void> = () => Promise.resolve()) {
    super();
  }

  async on(): Promise<void> {}

  ready(): void {
    this.calls.push('ready');
  }

  flush(): Promise<void> {
    this.calls.push('flush');
    return this.store();
  }
}

describe('AuthnAudit', function () {
  this.timeout(30000);

  const logged = useRecordedLog();
  const warnings = (): string[] => logged('authn-audit').map((e) => `${e.Variables.level} ${e.Variables.message}`);
  const start = useAudited();
  const fakeClock = (): sinon.SinonFakeTimers => sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  it('hands every event to every registered listener, and does not change the list of them', async () => {
    const [one, two] = [new Listening(), new Listening()];
    const { audit } = await start([one, two]);
    const types: AuthnEventType[] = ['login', 'token.use', 'token.use', 'key.use'];

    for (const type of types) await audit.publish(event(type));

    for (const listener of [one, two]) {
      assert.deepStrictEqual(listener.seen.map((e) => e.type), types);
      assert.strictEqual(audit.listeners().filter((l) => l === listener).length, 1);
    }
    assert.ok(Object.isFrozen(audit.listeners()));
    assert.deepStrictEqual(warnings(), []);
  });

  it('does not let a slow listener hold up the others', async () => {
    let release!: () => void;
    const slow = new Listening(() => new Promise((resolve) => (release = resolve)));
    let finished = false;
    const { audit, events } = await start([slow]);

    const published = audit.publish(event('logout')).then(() => (finished = true));
    await new Promise(setImmediate);
    assert.deepStrictEqual([slow.seen.length, events.all().length, finished], [1, 1, false]);

    release();
    await published;
  });

  it('hands all listeners one deep frozen copy, so none can change the event of the caller or of another', async () => {
    const [one, two] = [new Listening(), new Listening()];
    const { audit } = await start([one, two]);
    const e: AuthnEvent = { ...event('login'), actor: { type: 'user', id: 'u-9' }, data: { step: 'totp', nested: { list: ['a'] } } };

    await audit.publish(e);

    const [seen] = one.seen;
    assert.strictEqual(two.seen[0], seen);
    assert.deepStrictEqual(seen, e);
    const { data, identity, actor } = seen as { data: { nested: { list: string[] } } } & AuthnEvent;
    for (const part of [seen, identity, actor, data, data.nested, data.nested.list]) assert.ok(Object.isFrozen(part));
    for (const part of [e, e.identity, e.actor, e.data]) assert.ok(!Object.isFrozen(part));
  });

  it('publishIn stamps at, ip and userAgent from the context and leaves out empty ones', async () => {
    const listener = new Listening();
    const { audit } = await start([listener]);
    const identity = { type: 'user', id: 'u-1' };

    await audit.publishIn({ now: AT, ip: IP, userAgent: 'curl/8' }, { type: 'logout', outcome: 'success', identity });
    await audit.publishIn({ now: AT, ip: '', userAgent: '' }, { type: 'logout', outcome: 'failure' });

    assert.deepStrictEqual(listener.seen, [
      { type: 'logout', outcome: 'success', identity, at: AT, ip: IP, userAgent: 'curl/8' },
      { type: 'logout', outcome: 'failure', at: AT },
    ]);
  });

  it('a failing listener stops neither the others nor the caller, and its message and the event stay out of the log', async () => {
    const { audit, events } = await start([new Rejecting(), new Throwing()]);

    await audit.publish(event('login'));

    assert.strictEqual(events.ofType('login').length, 1);
    assert.deepStrictEqual(warnings().sort(), ['WARN AuthnAudit: listener Rejecting failed on a login event (Error)', 'WARN AuthnAudit: listener Throwing failed on a login event (TypeError)']);
    const entries = JSON.stringify(logged('authn-audit'));
    for (const value of ['hunter2', IP, 'u-1']) assert.ok(!entries.includes(value), value);
  });

  it('prints a ${...} placeholder in the event type as text', async () => {
    const { audit } = await start([new Rejecting()]);

    await audit.publish(event('${evil}' as AuthnEventType));

    assert.deepStrictEqual(warnings(), ['WARN AuthnAudit: listener Rejecting failed on a "${evil}" event (Error)']);
  });

  it('moves on from a listener that does not answer in time, and ignores its late failure', async () => {
    const late = new Listening(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late')), TIMEOUT_MS + 100)));
    const { audit, events } = await start([late]);
    const unhandled = sinon.spy();
    process.on('unhandledRejection', unhandled);
    const clock = fakeClock();
    let finished = false;

    try {
      const published = audit.publish(event('login')).then(() => (finished = true));
      await clock.tickAsync(TIMEOUT_MS - 1);
      assert.deepStrictEqual([events.ofType('login').length, finished], [1, false]);
      await clock.tickAsync(1);
      await published;
      await clock.tickAsync(100);
      await new Promise(setImmediate);
    } finally {
      process.off('unhandledRejection', unhandled);
    }

    assert.strictEqual(unhandled.callCount, 0);
    assert.deepStrictEqual(warnings(), [`WARN AuthnAudit: listener Listening timed out on a login event after ${TIMEOUT_MS} ms`]);
  });

  it('asks a listener whether it is ready when it resolves, and a refusal fails the boot', async () => {
    const listener = new Buffering();
    await start([listener]);
    assert.deepStrictEqual(listener.calls, ['ready']);

    class NotReady extends Listening {
      ready(): void {
        throw new Error('the trail is not configured');
      }
    }
    await assert.rejects(start([new NotReady()]), /the trail is not configured/);
  });

  it('settled() flushes the listeners that buffer, and a failing flush is logged, not thrown', async () => {
    const listener = new Buffering();
    const failing = new Buffering(() => Promise.reject(new TypeError('store down')));
    const { audit } = await start([failing, listener]);

    await audit.settled();

    assert.deepStrictEqual(listener.calls, ['ready', 'flush']);
    assert.deepStrictEqual(warnings(), ['WARN AuthnAudit: listener Buffering could not flush (TypeError)']);
  });

  it('bounds a flush that never ends by listenerTimeoutMs, and the disposal of the container flushes too', async () => {
    const hanging = new Buffering(never);
    const parts = await start([hanging], { raw: { authn: { audit: { listenerTimeoutMs: 50 } } } });
    const clock = fakeClock();

    const settled = parts.audit.settled();
    await clock.tickAsync(50);
    await settled;
    assert.deepStrictEqual(hanging.calls, ['ready', 'flush']);
    assert.match(warnings().join(), /listener Buffering could not flush/);

    const disposed = parts.dispose();
    await clock.tickAsync(50);
    await disposed;
    assert.deepStrictEqual(hanging.calls, ['ready', 'flush', 'flush']);
  });

  describe('its container', () => {
    it('a child that registers a listener keeps the ones of its parent, each built once', async () => {
      class Registered extends Listening {
        constructor() {
          super();
        }
      }
      class OfChild extends Registered {}
      const app = await createTestApp({ scope: 'child', bootstrap: false, register: (c) => c.register(Registered).as(AuthnEventListener) });
      try {
        const child = app.container.child();
        child.register(OfChild).as(AuthnEventListener);

        const [inParent, inChild] = [await app.container.resolve(AuthnAudit), await child.resolve(AuthnAudit)];

        assert.deepStrictEqual(inParent.listeners().map((l) => l.constructor.name), ['Registered']);
        assert.deepStrictEqual(inChild.listeners().map((l) => l.constructor.name), ['Registered', 'OfChild']);
        assert.strictEqual(inChild.listeners()[0], inParent.listeners()[0]);
      } finally {
        await app.dispose();
      }
    });

    it('warns when no AuthnEventListener is registered', async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, resolve: [AuthnAudit] });
      try {
        assert.deepStrictEqual(warnings(), ['WARN AuthnAudit: no AuthnEventListener is registered; authentication events are neither recorded nor acted on']);
      } finally {
        await app.dispose();
      }
    });

    it('fails with InvalidOperation, not a TypeError, when no schema filled authn.audit', async () => {
      const unfilled = createTestApp({ scope: 'child', bootstrap: false, configuration: UncheckedConfiguration, resolve: [AuthnAudit] });
      await assert.rejects(unfilled, (e: unknown) => e instanceof InvalidOperation && e.message.includes('authn.audit is unset'));
    });

    it('throws when used before resolve', async () => {
      const audit = new AuthnAudit();
      await assert.rejects(audit.publish(event('login')), (e: unknown) => e instanceof InvalidOperation && /not resolved/.test(e.message));
      assert.throws(() => audit.listeners(), InvalidOperation);
    });

    it('over() delivers to the listeners it is given and needs no container and no log', async () => {
      const listener = new Listening();
      await AuthnAudit.over([new Throwing(), listener]).publish(event('logout'));
      assert.deepStrictEqual(listener.seen.map((e) => e.type), ['logout']);
    });
  });
});
