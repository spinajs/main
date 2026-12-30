import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { BusMember, MessageBus, MessageTransport } from '../src/index.js';
import type { BusEnvelope } from '../src/index.js';
import { FakeTransport, FakeWire, ProcessBus } from '../src/testing/index.js';
import { createTestApp } from '@spinajs/testing';

describe('MessageBus members', () => {
  const wire = new FakeWire();
  const buses: ProcessBus[] = [];

  const withMember = (start: () => Promise<void>): ProcessBus => {
    class Member extends BusMember {
      public override resolve(): Promise<void> {
        return start();
      }
    }
    const container = DI.child({ isolateSingletons: true });
    container.register(Member).as(BusMember);
    const bus = new ProcessBus(new FakeTransport(wire), container);
    buses.push(bus);
    return bus;
  };

  afterEach(async () => {
    wire.sent.length = 0;
    for (const bus of buses.splice(0)) await bus.dispose();
  });

  it('start before the first message, once, and hear it', async () => {
    const heard: string[] = [];
    let starts = 0;
    const bus = withMember(async () => {
      starts += 1;
      await new Promise((resolve) => setImmediate(resolve));
      bus.subscribe(
        ({ tags }) => heard.push(...tags),
        () => undefined,
      );
    });
    await Promise.all([bus.publish(['t:1']), bus.publish(['t:2'])]);
    expect([starts, heard]).to.deep.eq([1, ['t:1', 't:2']]);
  });

  it('that fail to start or never finish do not keep the message from the other processes', async () => {
    const broken = withMember(() => Promise.reject(new Error('no store')));
    const lines: string[] = [];
    Object.defineProperty(broken, 'Log', { value: { error: ({ error }: { error: Error }, text: string) => lines.push(`${text}: ${error.message}`) } });
    await broken.publish(['t:1']);
    void withMember(() => new Promise(() => undefined)).publish(['t:2']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(wire.sent.map(({ tags }) => tags)).to.deep.eq([['t:1'], ['t:2']]);
    expect(lines).to.deep.eq(['message bus: a member did not start and does not hear this message: no store']);
  });

  it('that did not start are started again with the next message, and hear it', async () => {
    const heard: string[] = [];
    let starts = 0;
    const bus = withMember(async () => {
      starts += 1;
      if (starts === 1) throw new Error('no store yet');
      bus.subscribe(
        ({ tags }) => heard.push(...tags),
        () => undefined,
      );
    });
    Object.defineProperty(bus, 'Log', { value: { error: sinon.stub() } });
    await bus.publish(['t:1']);
    await bus.publish(['t:2']);
    expect([starts, heard]).to.deep.eq([2, ['t:2']]);
  });

  it('that fail to start do not keep the message from the listeners when the logger throws', async () => {
    const bus = withMember(() => Promise.reject(new Error('no store')));
    Object.defineProperty(bus, 'Log', { value: { error: sinon.stub().throws(new Error('no log target')) } });
    const heard: string[] = [];
    bus.subscribe(
      ({ tags }) => heard.push(...tags),
      () => undefined,
    );
    await bus.publish(['t:1']);
    expect(heard).to.deep.eq(['t:1']);
  });

  it('start outside the async context of the first publisher, as do the transport and the listening', async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: string[] = [];
    const note = (what: string): number => seen.push(`${what}: ${context.getStore() ?? 'none'}`);
    class ContextMember extends BusMember {
      public override async resolve(): Promise<void> {
        note('member');
      }
    }
    class ContextTransport extends FakeTransport {
      constructor() {
        super(wire);
      }
      public override async resolve(): Promise<void> {
        note('transport');
      }
      public override listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
        note('listening');
        return super.listen(receive, gap);
      }
    }
    const app = await createTestApp({
      register: (container) => {
        container.register(ContextTransport).as(MessageTransport);
        container.register(ContextMember).as(BusMember);
      },
    });
    try {
      const bus = await app.resolve(MessageBus);
      await context.run('transaction', async () => {
        await bus.publish(['t:1']);
        bus.subscribe(
          () => undefined,
          () => undefined,
        );
      });
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      await app.dispose();
    }
    expect(seen).to.have.members(['member: none', 'transport: none', 'listening: none']);
  });

  it('a refused listening is logged and tried again outside the async context of the first subscriber', async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: string[] = [];
    const bus = new ProcessBus(new FakeTransport(wire, 2));
    buses.push(bus);
    Object.defineProperty(bus, 'Log', { value: { error: () => seen.push(context.getStore() ?? 'none') } });
    await context.run('request', () => bus.live());
    expect(seen).to.deep.eq(['none', 'none']);
  });
});
