import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { AsyncService, Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import type { Log } from '@spinajs/log-common';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp, TestAppOptions } from '@spinajs/testing';
import { ListenerSet } from '@spinajs/util';
import { InProcessTransport, MessageBus, MessageBusBootstrapper, MessageTransport } from '../src/index.js';
import type { BusChannel, BusEnvelope, BusMessage } from '../src/index.js';
import { FakeTransport, FakeWire, ProcessBus } from '../src/testing/index.js';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const outcome = (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', String);

class Seen {
  public readonly heard: BusMessage[] = [];
  public gaps = 0;

  constructor(bus: MessageBus) {
    bus.subscribe(
      (message) => this.heard.push(message),
      () => (this.gaps += 1),
    );
  }
}

describe('MessageBus', () => {
  let wire: FakeWire;
  let lines: string[];
  const buses: MessageBus[] = [];

  const over = (transport: MessageTransport): ProcessBus => {
    const bus = new ProcessBus(transport);
    Object.defineProperty(bus, 'Log', { value: { error: ({ error }: { error: Error }, text: string) => lines.push(`${text}: ${error.message}`) } });
    buses.push(bus);
    return bus;
  };
  const start = (refusals = 0): ProcessBus => over(new FakeTransport(wire, refusals));

  beforeEach(() => {
    wire = new FakeWire();
    lines = [];
  });

  afterEach(async () => {
    sinon.restore();
    for (const bus of buses.splice(0)) await bus.dispose();
  });

  it('every process hears a message once; only the one that published it learns from whom', async () => {
    const [a, b] = [start(), start()];
    const [here, there] = [new Seen(a), new Seen(b)];
    await Promise.all([a.live(), b.live()]);

    await a.publish(['t:1'], { from: a });

    expect(here.heard).to.have.length(1);
    expect(here.heard[0]?.from).to.eq(a);
    expect(there.heard).to.deep.eq([{ tags: ['t:1'] }]);
  });

  it('inside a transaction this process hears it at once and again after the commit', async () => {
    let commit = (): Promise<void> => Promise.resolve();
    class TransactionTransport extends FakeTransport {
      public override async afterCommit(work: () => Promise<void>): Promise<void> {
        commit = work;
      }
    }
    const bus = over(new TransactionTransport(wire));
    const { heard } = new Seen(bus);

    await bus.publish(['t:1']);
    expect(heard).to.have.length(1);
    await commit();
    expect(heard).to.have.length(2);
  });

  it('sends on the given connection, and this process hears it only after the commit of that connection', async () => {
    const bus = over(new FakeTransport(wire));
    const { heard } = new Seen(bus);
    const committed = new ListenerSet<void>();
    const sent: BusEnvelope[] = [];
    const channel: BusChannel = {
      send: async (message) => void sent.push(message),
      afterCommit: async (work) => void committed.add(work),
    };

    await bus.publishThrough(channel, ['t:1']);
    expect([heard, wire.sent, sent.map(({ tags }) => tags)]).to.deep.eq([[], [], [['t:1']]]);
    await committed.emitAndWait();
    expect(heard).to.deep.eq([{ tags: ['t:1'] }]);
  });

  it('still sends on the given connection and tells this process after its end', async () => {
    const bus = over(new FakeTransport(wire));
    const { heard } = new Seen(bus);
    const sent: BusEnvelope[] = [];
    await bus.dispose();
    await bus.publishThrough({ send: async (message) => void sent.push(message), afterCommit: (work) => work() }, ['t:1']);

    expect([sent.map(({ tags }) => tags), heard]).to.deep.eq([[['t:1']], [{ tags: ['t:1'] }]]);
  });

  it('a message the given connection refuses rejects and is counted; this process is told after the sending', async () => {
    const bus = over(new FakeTransport(wire));
    const { heard } = new Seen(bus);
    const count = sinon.spy(Perf, 'count');
    const order: string[] = [];
    const channel: BusChannel = {
      send: async () => {
        order.push('send');
        throw new Error('log full');
      },
      afterCommit: async (work) => {
        order.push('tell');
        await work();
      },
    };

    expect(await outcome(bus.publishThrough(channel, ['t:1']))).to.contain('log full');
    expect([order, heard.length, count.calledWith('messageBus.publishFailed', 1)]).to.deep.eq([['send', 'tell'], 1, true]);
  });

  it('publish waits for the listeners of this process, the message does not', async () => {
    const bus = start();
    const gate = Promise.withResolvers<void>();
    bus.subscribe(
      () => gate.promise,
      () => undefined,
    );
    let done = false;
    const publishing = bus.publish(['t:1']).then(() => (done = true));
    await settle();
    expect([done, wire.sent.length]).to.deep.eq([false, 1]);
    gate.resolve();
    await publishing;
  });

  it('a refused message rejects and is counted; this process heard it', async () => {
    const count = sinon.spy(Perf, 'count');
    const bus = start();
    const { heard } = new Seen(bus);
    wire.down = true;
    expect(await outcome(bus.publish(['t:1']))).to.contain('the wire is down');
    expect(heard).to.have.length(1);
    expect(count.calledOnceWithExactly('messageBus.publishFailed', 1)).to.eq(true);
  });

  it('hands on the tags of a foreign message and no field it does not know', async () => {
    const bus = start();
    const { heard } = new Seen(bus);
    await bus.live();
    wire.receivers.emit(Object.assign({ origin: 'newer', tags: ['t:1'] }, { version: 2, from: 'x' }));
    expect(heard).to.deep.eq([{ tags: ['t:1'] }]);
  });

  it('tries again until the transport listens, once for all listeners; each then hears one gap', async () => {
    const bus = start(2);
    const [first, second] = [new Seen(bus), new Seen(bus)];
    expect([first.gaps, second.gaps]).to.deep.eq([0, 0]);
    await bus.live();
    expect([first.gaps, second.gaps, wire.receivers.size]).to.deep.eq([1, 1, 1]);
    expect(lines).to.deep.eq(new Array(2).fill('message bus: cannot listen to the other processes, trying again: the wire refuses to listen'));
  });

  it('tries again also when the logger throws', async () => {
    const bus = start(1);
    const error = sinon.stub(Reflect.get(bus, 'Log') as Log, 'error').throws(new Error('no log target'));
    const live = bus.live();
    expect(await outcome(Reflect.get(bus, 'connection') as Promise<void>)).to.eq('ok');
    await live;
    expect(error.callCount).to.eq(1);
  });

  it('a listener that joins later hears a gap of its own, and a gap of the transport reaches all', async () => {
    const bus = start();
    const first = new Seen(bus);
    await bus.live();
    const second = new Seen(bus);
    expect([first.gaps, second.gaps]).to.deep.eq([1, 1]);
    wire.gaps.emit();
    expect([first.gaps, second.gaps]).to.deep.eq([2, 2]);
  });

  it('a gap listener that fails when it joins later is logged and can still leave', async () => {
    const bus = start();
    await bus.live();
    const heard: string[] = [];
    const failing: (() => void)[] = [
      () => {
        throw new Error('gap threw');
      },
      () => Promise.reject(new Error('gap rejected')),
    ];

    const leave = failing.map((onGap) => bus.subscribe(({ tags }) => heard.push(...tags), onGap));
    leave.forEach((off) => off());
    await settle();
    await bus.publish(['t:1']);

    expect(lines).to.deep.eq(['message bus: a gap listener failed: gap threw', 'message bus: a gap listener failed: gap rejected']);
    expect(heard).to.deep.eq([]);
  });

  it('logs a listener that fails, and calls none that left', async () => {
    const bus = start();
    const fail = (): never => {
      throw new Error('broken');
    };
    bus.subscribe(fail, fail);
    const leave = bus.subscribe(
      () => lines.push('called'),
      () => lines.push('called'),
    );
    leave();
    await bus.live();
    await bus.publish(['t:1']);
    expect(lines).to.deep.eq(['message bus: a gap listener failed: broken', 'message bus: a listener failed: broken']);
  });

  describe('with a logger that throws', () => {
    const unwritable = (): ProcessBus => {
      const bus = start();
      sinon.stub(Reflect.get(bus, 'Log') as Log, 'error').throws(new Error('no log target'));
      return bus;
    };

    it('does not keep a message from the listeners after a failing one', async () => {
      const bus = unwritable();
      const fail = (): never => {
        throw new Error('broken');
      };
      bus.subscribe(fail, () => undefined);
      const { heard } = new Seen(bus);
      await bus.live();

      wire.receivers.emit({ origin: 'elsewhere', tags: ['t:1'] });
      expect(await outcome(bus.publish(['t:2']))).to.eq('ok');

      expect(heard.map(({ tags }) => tags)).to.deep.eq([['t:1'], ['t:2']]);
    });

    it('does not stop listening after a gap listener that fails', async () => {
      const bus = unwritable();
      bus.subscribe(
        () => undefined,
        () => {
          throw new Error('broken');
        },
      );
      expect(await outcome(Reflect.get(bus, 'connection') as Promise<void>)).to.eq('ok');
    });

    it('leaves no unhandled rejection of an async listener that fails', async () => {
      const bus = unwritable();
      const calls = sinon.stub().rejects(new Error('broken'));
      bus.subscribe(calls, () => undefined);
      await bus.live();
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);

      wire.receivers.emit({ origin: 'elsewhere', tags: ['t:1'] });
      await settle();
      await settle();
      process.off('unhandledRejection', unhandled);

      expect(calls.callCount).to.eq(1);
      expect(unhandled.callCount).to.eq(0);
    });
  });

  describe('dispose', () => {
    it('leaves the transport, refuses to publish and takes no listener', async () => {
      const bus = start();
      await bus.live();
      await bus.dispose();
      const late = new Seen(bus);
      expect(await outcome(bus.publish(['t:1']))).to.contain('disposed');
      expect([bus.Disposed, late.gaps, wire.receivers.size, wire.sent.length]).to.deep.eq([true, 0, 0, 0]);
    });

    it('ends also when the transport fails to stop listening', async () => {
      const transport = new FakeTransport(wire);
      sinon.stub(transport, 'listen').resolves(() => {
        throw new Error('gone already');
      });
      const bus = over(transport);
      await bus.live();
      expect(await outcome(bus.dispose())).to.eq('ok');
      expect([bus.Disposed, lines]).to.deep.eq([true, ['message bus: the transport failed when the bus left it: gone already']]);
    });

    it('ends the wait for the next try, which never keeps the process alive', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const bus = start(1);
      const timers = sinon.spy(clock, 'setTimeout');
      new Seen(bus);
      await settle();
      expect(clock.countTimers()).to.eq(1);
      expect(timers.firstCall.returnValue).to.satisfy((timer: NodeJS.Timeout) => !timer.hasRef());
      await bus.dispose();
      expect(clock.countTimers()).to.eq(0);
    });

    it('uses no transport that starts later, leaves one that listens later, and does not try a late refusal again', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const left = sinon.spy();
      const answers = [Promise.withResolvers<() => void>(), Promise.withResolvers<() => void>()] as const;
      const listening = answers.map(({ promise }) => {
        const transport = new FakeTransport(wire);
        sinon.stub(transport, 'listen').returns(promise);
        return over(transport);
      });
      const started = Promise.withResolvers<MessageTransport>();
      const never = new FakeTransport(wire);
      const listen = sinon.spy(never, 'listen');
      const starting = start();
      Object.assign(starting, { transport: () => started.promise });
      for (const bus of [...listening, starting]) new Seen(bus);
      await settle();
      for (const bus of buses) await bus.dispose();

      answers[0].resolve(left);
      answers[1].reject(new Error('too late'));
      started.resolve(never);
      await settle();

      expect([left.callCount, listen.callCount, clock.countTimers(), lines]).to.deep.eq([1, 0, 0, []]);
    });
  });

  describe('in an application', () => {
    class OneTransport extends FakeTransport {
      constructor() {
        super(new FakeWire());
      }
    }
    class OtherTransport extends OneTransport {}
    const appWith = (transports: (typeof OneTransport)[], transport?: string): Promise<TestApp> => {
      const register: TestAppOptions['register'] = (container) => transports.forEach((type) => container.register(type).as(MessageTransport));
      return createTestApp({ scope: 'child', register, config: transport === undefined ? {} : { messageBus: { transport } } });
    };
    const busWith = async (transports: (typeof OneTransport)[], transport?: string): Promise<MessageBus> => (await appWith(transports, transport)).resolve(MessageBus);

    afterEach(() => disposeTestApps());

    it('takes the only transport that leaves the process, else the one that stays in it', async () => {
      expect(await (await busWith([])).transport()).to.be.instanceOf(InProcessTransport);
      expect(await (await busWith([OneTransport])).transport()).to.be.instanceOf(OneTransport);
    });

    it('with two of them the application does not start without the name of one, and takes the named one', async () => {
      const both = [OneTransport, OtherTransport];
      expect(await outcome(appWith(both))).to.match(/messageBus\.transport is not set.*OneTransport, OtherTransport.*name one/);
      expect(await outcome(appWith(both, 'ThirdTransport'))).to.match(/messageBus\.transport names 'ThirdTransport'.*OneTransport, OtherTransport\).*system\.cli\.imports/);
      expect(await (await busWith(both, 'OtherTransport')).transport()).to.be.instanceOf(OtherTransport);
    });

    it('takes an empty name as none, when the configuration checks no schema', async () => {
      class Unchecked extends FrameworkConfiguration {
        protected override loadSources(): void {
          this.Sources = [];
        }
        protected override onLoad(): unknown {
          return { messageBus: { transport: '' } };
        }
        protected override validate(): void {}
      }
      const app = await createTestApp({ scope: 'child', configuration: Unchecked });
      expect(await (await app.resolve(MessageBus)).transport()).to.be.instanceOf(InProcessTransport);
    });

    it('checks the name also when the bootstrapper runs after the configuration', async () => {
      const late = async (transport: string): Promise<IContainer> => {
        const register: TestAppOptions['register'] = (container) => container.register(OneTransport).as(MessageTransport);
        const { container } = await createTestApp({ scope: 'child', bootstrap: false, register, config: { messageBus: { transport } } });
        expect(container.isResolved(MessageBus)).to.eq(false);
        container.resolve(MessageBusBootstrapper).bootstrap();
        return container;
      };
      expect((await late('OneTransport')).isResolved(MessageBus)).to.eq(true);
      expect(await outcome(late('OtherTransport'))).to.contain("messageBus.transport names 'OtherTransport'");
    });

    it('starts a transport again that did not start, five seconds later', async () => {
      let starts = 0;
      class LateTransport extends OneTransport {
        public override async resolve(): Promise<void> {
          starts += 1;
          if (starts === 1) throw new Error('no database yet');
          await super.resolve();
        }
      }
      const bus = await busWith([LateTransport]);
      sinon.stub(Reflect.get(bus, 'Log') as Log, 'error');
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const seen = new Seen(bus);
      await settle();
      await clock.tickAsync(4999);
      expect([starts, seen.gaps]).to.deep.eq([1, 0]);
      await clock.tickAsync(1);
      await settle();
      expect([starts, seen.gaps]).to.deep.eq([2, 1]);
      clock.restore();
    });

    it('takes the message a service sends while it ends, when the application resolved that service before it used the bus', async () => {
      const wireOfApp = new FakeWire();
      class AppTransport extends FakeTransport {
        constructor() {
          super(wireOfApp);
        }
      }
      class Server extends AsyncService {
        @Autoinject(Container)
        protected Container: IContainer;

        public override async dispose(): Promise<void> {
          await this.Container.resolve(MessageBus).publish(['t:last']);
        }
      }
      const app = await appWith([AppTransport]);
      await app.resolve(Server);
      expect(app.container.isResolved(AppTransport), 'the start opens no transport').to.eq(false);
      await (await app.resolve(MessageBus)).publish(['t:1']);
      await app.dispose();
      expect(wireOfApp.sent.map(({ tags }) => tags)).to.deep.eq([['t:1'], ['t:last']]);
    });

    it('starts in a child container beside a running application, with the configuration of its own', async () => {
      await createTestApp();
      expect(await (await busWith([OneTransport, OtherTransport], 'OtherTransport')).transport()).to.be.instanceOf(OtherTransport);
    });

    it('ends with its container', async () => {
      const bus = await busWith([]);
      await disposeTestApps();
      expect(bus.Disposed).to.eq(true);
    });
  });
});
