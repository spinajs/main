import type { SendMessageCommandInput } from '@aws-sdk/client-sqs';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, type Constructor } from '@spinajs/di';
import type { IQueueMessage } from '@spinajs/queue';
import { SqsQueueClient, SqsSubscription } from '../../src/index.js';
import { resolveSqsClient } from './client.js';

export const STANDARD = 'https://sqs.eu-central-1.amazonaws.com/1/orders';
export const FIFO = 'https://sqs.eu-central-1.amazonaws.com/1/orders.fifo';
export const DLQ = 'https://sqs.eu-central-1.amazonaws.com/1/orders-dlq';
export const FIFO_DLQ = 'https://sqs.eu-central-1.amazonaws.com/1/orders-dlq.fifo';

export interface Receipt {
  attributes?: Record<string, string>;
  system?: { ApproximateReceiveCount?: string; MessageGroupId?: string };
  handler?: (m: IQueueMessage) => Promise<void>;
}

export class RecordingSqsClient extends SqsQueueClient {
  public sent: SendMessageCommandInput[] = [];
  public deleted: string[] = [];
  public clockMs = 1_000_000;
  public visibility: { url: string; seconds: number }[] = [];
  /** RedrivePolicy JSON by queue URL; a URL without an entry has no policy. */
  public redrive = new Map<string, string>();
  public redriveError?: Error;

  protected now(): number {
    return this.clockMs;
  }

  protected changeVisibility(url: string, _receiptHandle: string | undefined, seconds: number): Promise<void> {
    this.visibility.push({ url, seconds });
    return Promise.resolve();
  }

  protected redrivePolicyOf(url: string): Promise<string | undefined> {
    return this.redriveError ? Promise.reject(this.redriveError) : Promise.resolve(this.redrive.get(url));
  }

  protected sendMessage(input: SendMessageCommandInput): Promise<void> {
    this.sent.push(input);
    return Promise.resolve();
  }

  protected deleteMessage(_url: string, receiptHandle: string | undefined): Promise<void> {
    this.deleted.push(receiptHandle ?? '');
    return Promise.resolve();
  }

  /** No poll loop: a test hands messages in through deliver(). */
  protected pollLoop(): Promise<void> {
    return Promise.resolve();
  }

  public deliver(url: string, body: string, receipt: Receipt = {}): Promise<void> {
    const MessageAttributes = Object.fromEntries(Object.entries(receipt.attributes ?? {}).map(([name, value]) => [name, { DataType: 'String', StringValue: value }]));
    const desc = new SqsSubscription(url, url, undefined, false);
    desc.handlers.set(url, receipt.handler ?? (() => Promise.resolve()));
    return this.handleMessage(desc, { Body: body, ReceiptHandle: 'rh-1', MessageId: 'sqs-1', MessageAttributes, Attributes: receipt.system });
  }

  public receive(url: string, message: IQueueMessage, receipt: Receipt = {}): Promise<void> {
    return this.deliver(url, JSON.stringify(message), receipt);
  }

  /** Hands a message to the subscription of the URL, so its handlers run. `meanwhile` runs after the receive, before the handlers. */
  public receiveSubscribed(url: string, message: IQueueMessage, meanwhile?: () => void): Promise<void> {
    const desc = this.Subscriptions.all().find((s) => s.channel === url);
    if (!desc) {
      return Promise.reject(new Error(`no subscription for ${url}`));
    }
    meanwhile?.();
    return this.handleMessage(desc, { Body: JSON.stringify(message), ReceiptHandle: 'rh-1', MessageId: 'sqs-1' });
  }

  public get subscribedUrls(): string[] {
    return this.Subscriptions.all().map((s) => s.channel);
  }
}

export function conf(routing: Record<string, unknown>): Constructor<Configuration> {
  return class extends FrameworkConfiguration {
    protected onLoad(): unknown {
      return { queue: { routing }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] } };
    }
  };
}

/** `options` and `routing` are untyped, as a configuration file gives them. */
export async function recordingClient(o: { queue: string; dlq?: string; options?: Record<string, unknown>; routing?: Record<string, unknown> }): Promise<RecordingSqsClient> {
  DI.clearCache();
  DI.register(conf(o.routing ?? {})).as(Configuration);
  await DI.resolve(Configuration);
  return resolveSqsClient(RecordingSqsClient, {
    name: 'sqs',
    defaultQueueChannel: o.queue,
    defaultTopicChannel: o.queue,
    defaultQueueDeadLetterChannel: o.dlq,
    options: { region: 'eu-central-1', ...o.options },
  });
}
