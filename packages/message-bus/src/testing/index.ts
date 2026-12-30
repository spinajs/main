import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ListenerSet } from '@spinajs/util';
import { MessageBus } from '../bus.js';
import { MessageTransport } from '../transport.js';
import type { BusEnvelope } from '../transport.js';

/** What the processes of a test share: a message reaches every transport that listens, the sender's own included. */
export class FakeWire {
  public readonly sent: BusEnvelope[] = [];
  public readonly receivers = new ListenerSet<BusEnvelope>();
  /** `gaps.emit()`: every process may have missed messages, as after a reconnect. */
  public readonly gaps = new ListenerSet<void>();
  /** While true, send() rejects. */
  public down = false;
}

export class FakeTransport extends MessageTransport {
  /** @param refusals - how many calls of listen() fail before one succeeds */
  constructor(
    protected readonly wire: FakeWire,
    protected refusals = 0,
  ) {
    super();
  }

  public async send(message: BusEnvelope): Promise<void> {
    if (this.wire.down) throw new Error('the wire is down');
    this.wire.sent.push(message);
    this.wire.receivers.emit(message);
  }

  public async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    if (this.refusals-- > 0) throw new Error('the wire refuses to listen');
    const leave = [this.wire.receivers.add(receive), this.wire.gaps.add(gap)];
    return () => leave.forEach((off) => off());
  }
}

/** The bus of one process, without an application. It tries to listen again after 5 ms. */
export class ProcessBus extends MessageBus {
  protected override retryMs = 5;
  public override readonly transport: () => Promise<MessageTransport>;

  constructor(over: MessageTransport, container: IContainer = DI.child({ isolateSingletons: true })) {
    super();
    this.Container = container;
    this.transport = () => Promise.resolve(over);
  }

  /** Resolves once this process hears the others. */
  public live(): Promise<void> {
    return new Promise((resolve) => void this.subscribe(() => undefined, resolve));
  }
}
