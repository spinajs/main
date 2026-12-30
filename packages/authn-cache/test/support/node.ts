import type { CredentialChange } from '@spinajs/authn/contracts';
import { Container } from '@spinajs/di';
import { FakeTransport, ProcessBus } from '@spinajs/message-bus/testing';
import type { BusEnvelope } from '@spinajs/message-bus';
import type { FakeWire } from '@spinajs/message-bus/testing';
import { MessageBusCredentialChangeBus } from '../../src/index.js';

type LogLine = Record<string, unknown> & { readonly error: unknown };

function recordLog(target: object, lines: string[]): void {
  const error = (vars: LogLine, text: string): void => {
    const message = text.replace(/\$\{(\w+)\}/g, (_match, name: string) => String(vars[name]));
    lines.push(`${message}: ${vars.error instanceof Error ? vars.error.message : 'not an Error'}`);
  };
  Object.defineProperty(target, 'Log', { value: { error } });
}

/** One process of a test: a credential bus on a message bus of its own. `applied` is what a cache of this process drops. */
export class Node extends MessageBusCredentialChangeBus {
  public readonly heard: CredentialChange[] = [];
  public readonly applied: string[] = [];
  public readonly reports: string[] = [];
  private readonly own: ProcessBus;

  constructor(transport: FakeTransport) {
    super();
    // An empty container: the CacheService that `@spinajs/cache` registers would start with the bus and need a configuration.
    this.own = new ProcessBus(transport, new Container());
    this.Bus = this.own;
    recordLog(this, this.reports);
    recordLog(this.own, this.reports);
    this.own.subscribe(
      ({ tags }) => this.applied.push(...tags),
      () => undefined,
    );
    this.subscribe((change) => this.heard.push(change));
  }

  /** Resolves once this process hears the others. */
  public ready(): Promise<void> {
    return this.own.live();
  }

  public dispose(): Promise<void> {
    return this.own.dispose();
  }
}

/** In a transaction: the message leaves, and the publishing process hears it again, when the test commits. */
export class TransactionTransport extends FakeTransport {
  private readonly work: (() => Promise<void>)[] = [];

  public override async afterCommit(work: () => Promise<void>): Promise<void> {
    this.work.push(work);
  }

  public override async send(message: BusEnvelope): Promise<void> {
    this.work.push(() => super.send(message));
  }

  public async commit(): Promise<void> {
    for (const work of this.work.splice(0)) await work();
  }
}

/** Two processes on one wire, both listening; what they heard while connecting is forgotten. */
export async function pair(wire: FakeWire): Promise<readonly [Node, Node]> {
  const nodes = [new Node(new FakeTransport(wire)), new Node(new FakeTransport(wire))] as const;
  await Promise.all(nodes.map((node) => node.ready()));
  for (const node of nodes) node.heard.splice(0);
  return nodes;
}
