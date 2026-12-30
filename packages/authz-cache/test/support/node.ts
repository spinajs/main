import type { AuthzChange } from '@spinajs/authz';
import type { BusEnvelope, MessageTransport } from '@spinajs/message-bus';
import { FakeTransport, ProcessBus } from '@spinajs/message-bus/testing';
import type { FakeWire } from '@spinajs/message-bus/testing';
import { MessageBusChangeBus } from '../../src/index.js';

/** One process of a test: a MessageBusChangeBus on a message bus of its own. */
export class Node extends MessageBusChangeBus {
  public readonly heard: AuthzChange[] = [];
  /** The tags the message bus gives every listener of this process, its caches among them. */
  public readonly delivered: string[] = [];
  protected override Bus: ProcessBus;

  constructor(transport: MessageTransport) {
    super();
    this.Bus = new ProcessBus(transport);
    this.Bus.subscribe(
      ({ tags }) => this.delivered.push(...tags),
      () => undefined,
    );
    this.subscribe((change) => this.heard.push(change));
  }

  /** Resolves once this process hears the others. */
  public ready(): Promise<void> {
    return this.Bus.live();
  }

  public dispose(): Promise<void> {
    return this.Bus.dispose();
  }
}

/** Two processes on one wire, both listening. */
export async function pair(wire: FakeWire): Promise<readonly [Node, Node]> {
  const nodes = [new Node(new FakeTransport(wire)), new Node(new FakeTransport(wire))] as const;
  await Promise.all(nodes.map((node) => node.ready()));
  // Every start delivers one local '*' (its own test pins it); the other tests start after it.
  for (const node of nodes) node.heard.splice(0);
  return nodes;
}

/** Listens only once open() was called. */
export class LateTransport extends FakeTransport {
  private readonly gate = Promise.withResolvers<void>();
  public readonly open = this.gate.resolve;

  public override async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    await this.gate.promise;
    return super.listen(receive, gap);
  }
}
