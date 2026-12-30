import { ChangeMessageVisibilityCommand, DeleteMessageCommand, GetQueueAttributesCommand, ReceiveMessageCommand, SendMessageCommand, type Message, type ReceiveMessageCommandInput, type SendMessageCommandInput } from '@aws-sdk/client-sqs';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IMessageRoutingOption, IQueueConnectionOptions } from '@spinajs/queue';
import { setImmediate as nextTurn } from 'node:timers/promises';
import _ from 'lodash';
import * as sinon from 'sinon';
import { SqsQueueClient } from '../../src/index.js';
import { resolveSqsClient } from './client.js';
import { conf } from './recording-client.js';

export const VISIBILITY_SECONDS = 30;

interface Stored {
  id: string;
  input: SendMessageCommandInput;
  visibleAt: number;
  receives: number;
  receipt?: string;
}

/** SQS in memory, on a clock the test moves. Not covered: the order inside a FIFO group, redrive policies, a long poll that ends empty. */
export class FakeSqs {
  public clockMs = 1_000_000;

  private readonly queues = new Map<string, Stored[]>();
  private readonly dedupIds = new Set<string>();
  private readonly polls = new Set<() => void>();
  private ids = 0;

  /** Receives that wait for a message. A poll loop that has one has settled everything it received. */
  public get openPolls(): number {
    return this.polls.size;
  }

  public stored(url: string): SendMessageCommandInput[] {
    return this.queue(url).map((m) => m.input);
  }

  public advance(ms: number): void {
    this.clockMs += ms;
    this.wake();
  }

  public put(input: SendMessageCommandInput): void {
    const url = input.QueueUrl ?? '';
    if (url.endsWith('.fifo')) {
      if (!input.MessageGroupId || !input.MessageDeduplicationId) throw new Error('a FIFO send needs a group id and a deduplication id');
      const id = `${url} ${input.MessageDeduplicationId}`;
      // as SQS does: the send succeeds and the duplicate is dropped
      if (this.dedupIds.has(id)) return;
      this.dedupIds.add(id);
    }
    this.queues.set(url, [...this.queue(url), { id: `sqs-${++this.ids}`, input, visibleAt: this.clockMs + (input.DelaySeconds ?? 0) * 1000, receives: 0 }]);
    this.wake();
  }

  public async send(command: unknown, signal: unknown): Promise<unknown> {
    if (command instanceof SendMessageCommand) {
      this.put(command.input);
    } else if (command instanceof ReceiveMessageCommand) {
      return { Messages: await this.receive(command.input, signal) };
    } else if (command instanceof DeleteMessageCommand) {
      const { QueueUrl = '', ReceiptHandle } = command.input;
      this.queues.set(
        QueueUrl,
        this.queue(QueueUrl).filter((m) => m.receipt !== ReceiptHandle),
      );
    } else if (command instanceof ChangeMessageVisibilityCommand) {
      const { QueueUrl = '', ReceiptHandle, VisibilityTimeout = 0 } = command.input;
      for (const m of this.queue(QueueUrl)) if (m.receipt === ReceiptHandle) m.visibleAt = this.clockMs + VisibilityTimeout * 1000;
      this.wake();
    } else if (!(command instanceof GetQueueAttributesCommand)) {
      throw new Error('FakeSqs does not know this command');
    }
    return {};
  }

  private queue(url: string): Stored[] {
    return this.queues.get(url) ?? [];
  }

  private wake(): void {
    for (const look of [...this.polls]) look();
  }

  private receive(input: ReceiveMessageCommandInput, signal: unknown): Promise<Message[]> {
    if (!(signal instanceof AbortSignal)) throw new Error('a long poll needs an abort signal, or nothing can end it');
    return new Promise((resolve, reject) => {
      const look = () => {
        const messages = this.take(input);
        if (messages.length === 0) return;
        end();
        resolve(messages);
      };
      const abort = () => {
        end();
        reject(new Error('Request aborted'));
      };
      const end = () => {
        this.polls.delete(look);
        signal.removeEventListener('abort', abort);
      };
      this.polls.add(look);
      signal.addEventListener('abort', abort);
      look();
    });
  }

  private take({ QueueUrl = '', MaxNumberOfMessages = 1, VisibilityTimeout = VISIBILITY_SECONDS, MessageAttributeNames = [], MessageSystemAttributeNames = [] }: ReceiveMessageCommandInput): Message[] {
    const due = this.queue(QueueUrl)
      .filter((m) => m.visibleAt <= this.clockMs)
      .slice(0, MaxNumberOfMessages);
    return due.map((m) => {
      m.visibleAt = this.clockMs + VisibilityTimeout * 1000;
      m.receipt = `receipt-${++this.ids}`;
      m.receives++;
      return {
        MessageId: m.id,
        Body: m.input.MessageBody,
        ReceiptHandle: m.receipt,
        // SQS returns only what the receive asked for
        MessageAttributes: MessageAttributeNames.includes('All') ? m.input.MessageAttributes : undefined,
        Attributes: _.pick({ ApproximateReceiveCount: String(m.receives), MessageGroupId: m.input.MessageGroupId }, MessageSystemAttributeNames),
      };
    });
  }
}

/** The shipped client with the network cut off: every AWS call goes to {@link FakeSqs}. */
export class FakedSqsClient extends SqsQueueClient {
  public readonly Fake = new FakeSqs();

  public async resolve(): Promise<void> {
    await super.resolve();
    sinon.stub(this.Sqs, 'send').value((command: unknown, options: { abortSignal?: unknown } = {}) => this.Fake.send(command, options.abortSignal));
  }

  public get runningLoops(): number {
    return this.Loops.size;
  }

  /** Resolves once every subscribed queue has nothing left to deliver now. */
  public async idle(): Promise<void> {
    while (this.Fake.openPolls < this.Subscriptions.all().length) await nextTurn();
  }

  protected now(): number {
    return this.Fake.clockMs;
  }
}

/** A client in a container of its own. Dispose the container to end the test. */
export async function fakedClient(entry: Omit<IQueueConnectionOptions, 'service' | 'name'>, routing: Record<string, IMessageRoutingOption> = {}) {
  const container = DI.RootContainer.child({ isolateSingletons: true });
  container.register(conf(routing)).as(Configuration);
  await container.resolve(Configuration);
  const client = await resolveSqsClient(FakedSqsClient, { name: 'sqs', ...entry }, container);
  return { client, container };
}
