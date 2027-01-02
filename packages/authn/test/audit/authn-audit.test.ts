import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, InvalidConfiguration } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';

import { AUTHN_CONFIGURATION_SCHEMA, AuthnAudit, AuthnEventListener } from '../../src/index.js';
import type { AuditConfig, AuthnEvent, AuthnEventType } from '../../src/index.js';
import { UncheckedConfiguration, configurationOf } from '../behaviour/harness.js';
import { TestLog, useTestLog } from './test-log.js';

const expect = chai.expect;

const calls: string[] = [];

abstract class Recording extends AuthnEventListener {
  readonly events: AuthnEvent[] = [];
  async on(e: AuthnEvent): Promise<void> {
    calls.push(`${this.constructor.name}:${e.type}`);
    this.events.push(e);
  }
}

class FirstSink extends Recording {}
class SecondSink extends Recording {}
class ThirdSink extends Recording {}
class LastSink extends Recording {}

class RejectingSink extends AuthnEventListener {
  async on(e: AuthnEvent): Promise<void> {
    calls.push(`RejectingSink:${e.type}`);
    throw new Error(`db down for ${e.ip ?? ''} hunter2`);
  }
}

class QuietRejectingSink extends RejectingSink {}

class ThrowingSink extends AuthnEventListener {
  on(e: AuthnEvent): Promise<void> {
    calls.push(`ThrowingSink:${e.type}`);
    throw new TypeError(`sync failure ${e.ip ?? ''}`);
  }
}

class HangingSink extends AuthnEventListener {
  on(e: AuthnEvent): Promise<void> {
    calls.push(`HangingSink:${e.type}`);
    return new Promise(() => undefined);
  }
}

class LateRejectingSink extends AuthnEventListener {
  on(e: AuthnEvent): Promise<void> {
    calls.push(`LateRejectingSink:${e.type}`);
    return new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 40));
  }
}

class MutatingSink extends AuthnEventListener {
  readonly events: AuthnEvent[] = [];
  async on(e: AuthnEvent): Promise<void> {
    this.events.push(e);
    const tries: Array<() => void> = [() => ((e as { type: string }).type = 'logout'), () => ((e.identity as { id: string }).id = 'admin'), () => ((e.actor as { id: string }).id = 'admin'), () => ((e.data as { step: string }).step = 'none'), () => (e.data as { nested: { list: string[] } }).nested.list.push('x'), () => e.at.setTime(0)];
    for (const t of tries) {
      try {
        t();
      } catch {
        // frozen
      }
    }
  }
}

class NotASink {
  async on(): Promise<void> {}
}

const BASE: Class<unknown>[] = [FirstSink, SecondSink, ThirdSink];

class ChildSink extends Recording {}

// What AuthnAudit itself logs.
const auditorLines = (): string[] => TestLog.of('authn-audit').filter((e) => e.message.startsWith('AuthnAudit:')).map((e) => `${e.level} ${e.message}`);

const IP = '203.0.113.7';

const ev = (type: AuthnEventType, outcome: 'success' | 'failure' = 'success'): AuthnEvent => ({
  type,
  outcome,
  at: new Date('2026-10-03T10:00:00Z'),
  identity: { type: 'user', id: 'u-1' },
  ip: IP,
  strategy: 'local',
});

describe('AuthnAudit', function () {
  this.timeout(15000);

  const children: IContainer[] = [];

  useTestLog();

  before(() => {
    for (const t of BASE) DI.register(t).as(AuthnEventListener);
    DI.register(NotASink).asSelf();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
    for (const t of BASE) DI.uncache(t);
  });

  after(() => {
    for (const t of [...BASE, NotASink]) {
      DI.uncache(t);
      DI.unregister(t);
    }
  });

  async function childWith(audit: unknown): Promise<{ child: IContainer; configuration: Configuration }> {
    const child = DI.RootContainer.child();
    children.push(child);
    child.register(AUTHN_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(configurationOf({ authn: { audit } }, undefined, true)).as(Configuration);
    return { child, configuration: await child.resolve(Configuration) };
  }

  async function withSinks(types: Class<unknown>[], fn: () => Promise<void>): Promise<void> {
    for (const t of types) DI.register(t).as(AuthnEventListener);
    try {
      await fn();
    } finally {
      for (const t of types) {
        DI.uncache(t);
        DI.unregister(t);
      }
    }
  }

  async function boot(audit: unknown): Promise<AuthnAudit> {
    const { child } = await childWith(audit);
    return child.resolve(AuthnAudit);
  }

  async function failure(audit: unknown): Promise<unknown> {
    try {
      await boot(audit);
    } catch (e) {
      return e;
    }
    return undefined;
  }

  async function bootFails(audit: unknown, ...paths: string[]): Promise<string> {
    const error = await failure(audit);
    expect(error, 'the boot fails').to.be.instanceOf(InvalidConfiguration);
    const found = (error as InvalidConfiguration).violations.map((v) => v.path);
    for (const p of paths) expect(found).to.include(p);
    return (error as Error).message;
  }

  const sinkNames = (a: AuthnAudit): string[] => a.listeners().map((s) => s.constructor.name);

  describe('sinks', () => {
    it('publishes every event to every registered sink, in registration order', async () => {
      const a = await boot({});
      await a.publish(ev('login', 'failure'));
      await a.publish(ev('login'));
      expect(calls).to.deep.equal(['FirstSink:login', 'SecondSink:login', 'ThirdSink:login', 'FirstSink:login', 'SecondSink:login', 'ThirdSink:login']);
      const first = (await DI.resolve(FirstSink)).events.map((e) => e.outcome);
      const second = (await DI.resolve(SecondSink)).events.map((e) => e.outcome);
      expect(first).to.deep.equal(['failure', 'success']);
      expect(second).to.deep.equal(first);
    });

    it('keeps every registered sink when authn.audit is unset', async () => {
      for (const audit of [{}, undefined]) {
        const a = await boot(audit);
        for (const t of BASE) expect(sinkNames(a)).to.include(t.name);
      }
    });

    it('resolves the sinks through DI as singletons, each once', async () => {
      const a = await boot({});
      expect(a.listeners()).to.include(await DI.resolve(FirstSink));
      expect(sinkNames(a).filter((n) => n === 'FirstSink')).to.have.length(1);
      expect(Object.isFrozen(a.listeners())).to.equal(true);
    });

    it('delivers to all sinks concurrently', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      class GatedSink extends AuthnEventListener {
        async on(): Promise<void> {
          calls.push('GatedSink:start');
          await gate;
          calls.push('GatedSink:end');
        }
      }
      await withSinks([GatedSink, LastSink], async () => {
        const a = await boot({});
        const done = a.publish(ev('logout'));
        try {
          await new Promise((r) => setTimeout(r, 10));
          expect(calls).to.include.members(['GatedSink:start', 'LastSink:logout']);
          expect(calls).to.not.include('GatedSink:end');
        } finally {
          release();
        }
        await done;
        expect(calls).to.include('GatedSink:end');
      });
    });

    it('publishes every successful token.use and key.use', async () => {
      const a = await boot({});
      for (let i = 0; i < 5; i++) await a.publish(ev('token.use'));
      await a.publish(ev('key.use'));
      const first = (await DI.resolve(FirstSink)).events.map((e) => e.type);
      expect(first).to.deep.equal(['token.use', 'token.use', 'token.use', 'token.use', 'token.use', 'key.use']);
    });

    it('publishIn stamps at, ip and userAgent from the context and leaves out empty ones and undefined fields', async () => {
      const a = await boot({});
      const now = new Date('2026-10-03T11:00:00Z');
      await a.publishIn({ now, ip: IP, userAgent: 'curl/8' }, { type: 'logout', outcome: 'success', identity: { type: 'user', id: 'u-1' } });
      await a.publishIn({ now, ip: '', userAgent: '' }, { type: 'logout', outcome: 'failure', session: undefined, data: undefined });
      const [full, bare] = (await DI.resolve(FirstSink)).events;
      expect(full).to.deep.include({ type: 'logout', outcome: 'success', at: now, ip: IP, userAgent: 'curl/8', identity: { type: 'user', id: 'u-1' } });
      expect(bare).to.have.all.keys('type', 'outcome', 'at');
      expect(bare.at.getTime()).to.equal(now.getTime());
    });

    it('publishIn never rejects because of a sink', async () => {
      await withSinks([RejectingSink, ThrowingSink, LastSink], async () => {
        const a = await boot({});
        await a.publishIn({ now: new Date() }, { type: 'logout', outcome: 'success' });
        expect(calls).to.include('LastSink:logout');
      });
    });

    it('hands all sinks the same frozen event', async () => {
      await withSinks([MutatingSink, LastSink], async () => {
        const a = await boot({});
        const e = ev('login');
        await a.publish(e);
        const mutated = (await DI.resolve(MutatingSink)).events[0];
        const seen = (await DI.resolve(LastSink)).events[0];
        expect(seen).to.equal(mutated);
        expect(seen).to.not.equal(e);
      });
    });

    it('prints a ${...} placeholder in the sink name and event type as text', async () => {
      class Sink$ extends AuthnEventListener {
        async on(): Promise<void> {
          throw new Error('x');
        }
      }
      await withSinks([Sink$], async () => {
        const a = await boot({});
        await a.publish({ ...ev('login'), type: '${evil}' as AuthnEventType });
        expect(auditorLines()).to.deep.equal(['warn AuthnAudit: listener "Sink$" failed on a "${evil}" event (Error)']);
      });
    });

    it('a failing sink stops neither the other sinks nor the caller', async () => {
      await withSinks([RejectingSink, ThrowingSink, LastSink], async () => {
        const a = await boot({});
        await a.publish(ev('login'));
        expect(calls).to.deep.equal(['FirstSink:login', 'SecondSink:login', 'ThirdSink:login', 'RejectingSink:login', 'ThrowingSink:login', 'LastSink:login']);
        const failures = auditorLines().filter((l) => l.startsWith('warn'));
        expect(failures).to.have.length(2);
        const rejecting = failures.find((l) => l.includes('listener RejectingSink failed'));
        const throwing = failures.find((l) => l.includes('listener ThrowingSink failed'));
        expect(rejecting).to.contain('login').and.contain('(Error)');
        expect(throwing).to.contain('(TypeError)');
      });
    });

    it('logs a sink failure without the error message or event values', async () => {
      await withSinks([QuietRejectingSink], async () => {
        const a = await boot({});
        await a.publish(ev('login'));
        const all = auditorLines().join(' ');
        expect(all).to.contain('QuietRejectingSink');
        expect(all).to.not.contain('hunter2');
        expect(all).to.not.contain(IP);
        expect(all).to.not.contain('u-1');
      });
    });

    it('moves on from a sink that does not settle within authn.audit.listenerTimeoutMs', async () => {
      await withSinks([HangingSink, LastSink], async () => {
        const a = await boot({ listenerTimeoutMs: 20 });
        const started = Date.now();
        await a.publish(ev('login'));
        expect(Date.now() - started).to.be.below(1000);
        expect(calls).to.deep.equal(['FirstSink:login', 'SecondSink:login', 'ThirdSink:login', 'HangingSink:login', 'LastSink:login']);
        expect(auditorLines()).to.have.length(1);
        expect(auditorLines()[0]).to.match(/^warn /);
        expect(auditorLines()[0]).to.contain('listener HangingSink timed out on a login event');
        expect(auditorLines()[0]).to.not.contain(IP);
        expect(auditorLines()[0]).to.not.contain('u-1');
      });
    });

    it('ignores a timed-out sink that rejects later, without an unhandled rejection', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (r: unknown) => unhandled.push(r);
      process.on('unhandledRejection', onUnhandled);
      try {
        await withSinks([LateRejectingSink], async () => {
          const a = await boot({ listenerTimeoutMs: 10 });
          await a.publish(ev('login'));
          await new Promise((r) => setTimeout(r, 80));
          expect(auditorLines()).to.have.length(1);
          expect(auditorLines()[0]).to.contain('timed out');
        });
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
      expect(unhandled).to.deep.equal([]);
    });

    it('hands sinks a deep frozen copy, so no sink changes the caller or another sink', async () => {
      await withSinks([MutatingSink, LastSink], async () => {
        const a = await boot({});
        const e: AuthnEvent = { ...ev('login'), actor: { type: 'user', id: 'u-9' }, data: { step: 'totp', nested: { list: ['a'] } } };
        const before = JSON.stringify(e);
        await a.publish(e);
        expect(JSON.stringify(e), "the caller's event").to.equal(before);
        const seen = (await DI.resolve(LastSink)).events[0];
        expect(JSON.stringify(seen), 'what the next sink sees').to.equal(before);
        expect(seen).to.not.equal(e);
        expect(seen.identity).to.not.equal(e.identity);
        for (const o of [seen, seen.identity, seen.actor, seen.data, (seen.data as { nested: object }).nested, (seen.data as { nested: { list: object } }).nested.list]) {
          expect(Object.isFrozen(o)).to.equal(true);
        }
      });
    });

    it('warns when no AuthnEventListener is registered, and not when one is', async () => {
      await boot({});
      expect(auditorLines()).to.deep.equal([]);

      for (const t of BASE) {
        DI.uncache(t);
        DI.unregister(t);
      }
      try {
        expect((await boot({})).listeners()).to.deep.equal([]);
        expect(auditorLines()).to.deep.equal(['warn AuthnAudit: no AuthnEventListener is registered; authentication events are neither recorded nor acted on']);
      } finally {
        for (const t of BASE) DI.register(t).as(AuthnEventListener);
      }
    });

    it('does not take a class that is not registered as an AuthnEventListener', async () => {
      expect(sinkNames(await boot({}))).to.not.include('NotASink');
    });

    it('resolves sinks registered as factories', async () => {
      const shared = new FirstSink();
      const factory = { FactorySink: () => shared }.FactorySink;
      const list = DI.RootContainer.getRegisteredTypes(AuthnEventListener);
      DI.register(factory).as(AuthnEventListener);
      try {
        expect((await boot({})).listeners()).to.include(shared);
      } finally {
        // DI.unregister matches by type name, and every factory's type name is 'Function'.
        list.splice(list.indexOf(factory as never), 1);
      }
    });

    it('keeps unnamed factory sinks apart', async () => {
      const one = new FirstSink();
      const two = new SecondSink();
      const factories = [() => one, () => two];
      expect(factories.map((f) => f.name)).to.deep.equal(['', '']);
      const list = DI.RootContainer.getRegisteredTypes(AuthnEventListener);
      for (const f of factories) DI.register(f).as(AuthnEventListener);
      try {
        const a = await boot({});
        expect(a.listeners()).to.include(one).and.include(two);
      } finally {
        for (const f of factories) list.splice(list.indexOf(f as never), 1);
      }
    });

    it('throws when used before resolve', async () => {
      const a = new AuthnAudit();
      let error: unknown;
      try {
        await a.publish(ev('login'));
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidOperation);
      expect((error as Error).message).to.match(/not resolved/);
      expect(() => a.listeners()).to.throw(InvalidOperation);
    });
  });

  describe('configuration', () => {
    it('takes the defaults from the schema, also when authn.audit is unset', async () => {
      for (const audit of [{}, undefined]) {
        const a = await boot(audit);
        expect((a as unknown as { Config: AuditConfig }).Config).to.deep.equal({ listenerTimeoutMs: 2000 });
      }
    });

    it('refuses the removed keys, naming each', async () => {
      await bootFails({ sampleUse: 0.5 }, 'authn.audit.sampleUse');
      await bootFails({ sinkTimeoutMs: 2000 }, 'authn.audit.sinkTimeoutMs');
      await bootFails({ hashIdentifiers: false }, 'authn.audit.hashIdentifiers');
      await bootFails({ retentionDays: 30 }, 'authn.audit.retentionDays');
      await bootFails({ purgeInterval: 60000 }, 'authn.audit.purgeInterval');
    });

    it('fails boot on malformed authn.audit values, naming the path of each', async () => {
      await bootFails('AuthnAuditRecorder', 'authn.audit');
      await bootFails({ sink: ['FirstSink'] }, 'authn.audit.sink');
      await bootFails({ typo: 1 }, 'authn.audit.typo');
      await bootFails({ sinks: ['FirstSink'] }, 'authn.audit.sinks');
      await bootFails({ hashKey: 'k'.repeat(40) }, 'authn.audit.hashKey');
      await bootFails({ hashKey: { secret: 'short' } }, 'authn.audit.hashKey.secret');
      await bootFails({ hashKey: { secret: 'k'.repeat(32), version: 1 } }, 'authn.audit.hashKey.version');
      for (const v of [0, -1, 1.5, 60001, Number.NaN]) await bootFails({ listenerTimeoutMs: v }, 'authn.audit.listenerTimeoutMs');
      await bootFails({ hashKey: { secret: 7 } }, 'authn.audit.hashKey.secret');
    });

    it('reports every bad value of one boot', async () => {
      await bootFails({ hashKey: { secret: 'short' }, listenerTimeoutMs: 0, typo: 1 }, 'authn.audit.hashKey.secret', 'authn.audit.listenerTimeoutMs', 'authn.audit.typo');
    });

    it('does not echo config values', async () => {
      expect(await bootFails({ hashKey: { secret: 'hunter2-hunter2' } }, 'authn.audit.hashKey.secret')).to.not.contain('hunter2');
      expect(await bootFails({ hashKey: 'hunter2-hunter2-hunter2-hunter2-hunter2' }, 'authn.audit.hashKey')).to.not.contain('hunter2');
      expect(await bootFails({ listenerTimeoutMs: 'hunter2' }, 'authn.audit.listenerTimeoutMs')).to.not.contain('hunter2');
      expect(await bootFails('hunter2', 'authn.audit')).to.not.contain('hunter2');
    });

    it('keeps the root sinks when a child container registers its own sink', async () => {
      const { child } = await childWith({});
      child.register(ChildSink).as(AuthnEventListener);
      const a = await child.resolve(AuthnAudit);
      await a.publish(ev('login'));
      expect(calls).to.have.members(['FirstSink:login', 'SecondSink:login', 'ThirdSink:login', 'ChildSink:login']);
      expect(a.listeners()).to.include(await DI.resolve(FirstSink));
    });

    it('fails with InvalidOperation, not a TypeError, when no schema filled authn.audit', async () => {
      const child = DI.RootContainer.child();
      children.push(child);
      child.register(UncheckedConfiguration).as(Configuration);
      await child.resolve(Configuration);
      try {
        await child.resolve(AuthnAudit);
        expect.fail('expected the call to fail');
      } catch (e) {
        expect(e).to.be.instanceOf(InvalidOperation);
        expect((e as Error).message).to.contain('authn.audit is unset');
      }
    });
  });

  describe('over explicit sinks', () => {
    it('delivers to every sink with the same rules: a failing or hanging sink neither rejects nor holds the caller', async () => {
      const warnings: string[] = [];
      const last = new LastSink();
      const a = AuthnAudit.over([new RejectingSink(), new ThrowingSink(), new HangingSink(), last], { listenerTimeoutMs: 20, log: { warn: (_v: unknown, m?: string) => void warnings.push(String(m)) } as never });
      const started = Date.now();
      await a.publishIn({ now: new Date('2026-10-03T10:00:00Z'), ip: IP }, { type: 'login', outcome: 'success' });
      expect(Date.now() - started).to.be.below(1000);
      expect(calls).to.deep.equal(['RejectingSink:login', 'ThrowingSink:login', 'HangingSink:login', 'LastSink:login']);
      expect(last.events[0]).to.deep.include({ type: 'login', ip: IP });
      expect(Object.isFrozen(last.events[0])).to.equal(true);
      expect(warnings).to.have.length(3);
      expect(warnings.filter((w) => w.includes('timed out'))).to.have.length(1);
    });

    it('needs no container and no log', async () => {
      const last = new LastSink();
      await AuthnAudit.over([new ThrowingSink(), last]).publish(ev('logout'));
      expect(last.events.map((e) => e.type)).to.deep.equal(['logout']);
    });
  });

  describe('@spinajs/authn/audit', () => {
    it('exports the AuthnAudit of the root entry', async () => {
      const root = await import('@spinajs/authn');
      const sub = await import('@spinajs/authn/audit');
      expect(sub.AuthnAudit).to.equal(root.AuthnAudit);
    });
  });
});
