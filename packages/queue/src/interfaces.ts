import { AsyncService, Constructor, IInstanceCheck, IMappableService } from '@spinajs/di';
import { ev } from './helpers.js';
import { DateTime } from 'luxon';
import _ from 'lodash';
import { Log, Logger } from '@spinajs/log';
import { Config } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IQueueOutboxConfig } from './outbox/config.js';

export enum QueueMessageType {
  Job = 'JOB',
  Event = 'EVENT',
}

/** Who emitted a message. Written by a `QueueMessageHook`; queue itself never trusts it. */
export interface IQueueInitiator {
  readonly type: string;
  readonly id: string;
  readonly ceiling?: unknown;
}

export interface IQueueMessage {
  CreatedAt: DateTime;
  Name: string;
  Type: QueueMessageType;

  Persistent: boolean;

  Priority: number;

  /**
   * The time in milliseconds that a message will wait before being scheduled to be delivered by the broker
   */
  ScheduleDelay?: number;

  /**
   * The time in milliseconds to wait after the start time to wait before scheduling the message again
   */
  SchedulePeriod?: number;

  /**
   * The number of times to repeat scheduling a message for delivery
   */
  ScheduleRepeat?: number;

  /**
   * Use a Cron entry to set the schedule
   */
  ScheduleCron?: string;

  Initiator?: IQueueInitiator;

  /** Set by `QueueService.emit()` when absent; transports carry it to the consumer. */
  MessageId?: string;

  /** Application and standard ({@link QueueHeaders}) headers, carried as broker headers. */
  Headers?: Record<string, string>;
}

export interface IQueueJob extends IQueueMessage {
  RetryCount: number;
  JobId?: string;
}

export interface PublishDirectOptions {
  /** Queue connections that already confirmed this message (an outbox retry). */
  skip?: readonly string[];
  /** Receives the name of every connection that confirmed the message in this call. */
  published?: string[];
}

export abstract class QueueService extends AsyncService {
  @Config('queue')
  protected Configuration: IQueueConfiguration;

  /**
   * Emit a message. For jobs the generated JobId is returned so the caller can
   * correlate the job with its progress/status (e.g. via queue-http-progress).
   * Returns undefined for non-job messages.
   */
  public abstract emit(event: IQueueMessage | QueueEvent | QueueJob): Promise<string | undefined>;
  public abstract consume<T extends QueueMessage>(event: Constructor<QueueMessage>, callback?: (message: T) => Promise<void>, subscriptionId?: string, durable?: boolean): Promise<void>;
  public abstract stopConsuming(event: Constructor<QueueMessage>): Promise<void>;
  public abstract get(connection?: string): QueueClient;

  /** Sends to the brokers now, bypassing the outbox; the outbox relay publishes through it. */
  public abstract publishDirect(message: IQueueMessage, options?: PublishDirectOptions): Promise<void>;

  protected getConnectionsForMessage(event: IQueueMessage | Constructor<QueueMessage>): string[] {
    const eventName = ((event as IQueueMessage).Name ?? (event as Constructor<QueueMessage>).name);
    const option: string | IMessageRoutingOption | string[] | IMessageRoutingOption[] = (this.Configuration.routing as any)[eventName] ?? this.Configuration.default;

    if (_.isString(option)) {
      return [this.Configuration.default];
    }

    if (_.isArray(option)) {
      return _.uniq(
        option.map((x): string => {
          if (_.isString(x)) {
            return this.Configuration.default;
          }

          return x.connection ?? this.Configuration.default;
        }),
      );
    } else {
      return [option.connection ?? this.Configuration.default];
    }
  }
}

export function isJob(event: IQueueMessage): event is QueueJob {
  return event.Type === QueueMessageType.Job;
}

/**
 * Events are messages send via queue, we do not want to track it, dont care about result, no retry policy on failed execution etc.
 */
export abstract class QueueMessage implements IQueueMessage {
  [key: string]: any;

  public CreatedAt: DateTime;

  // event name
  // defaults to class name
  public Name: string;

  public Type!: QueueMessageType;

  public Persistent!: boolean;

  public Priority!: number;

  /**
   * The time in milliseconds that a message will wait before being scheduled to be delivered by the broker
   */
  public ScheduleDelay!: number | undefined;

  /**
   * The time in milliseconds to wait after the start time to wait before scheduling the message again
   */
  public SchedulePeriod!: number | undefined;

  /**
   * The number of times to repeat scheduling a message for delivery
   */
  public ScheduleRepeat!: number | undefined;

  /**
   * Use a Cron entry to set the schedule
   */
  public ScheduleCron!: string | undefined;

  public Initiator?: IQueueInitiator;

  public MessageId?: string;

  public Headers?: Record<string, string>;

  constructor(data?: any) {
    if (data) {
      this.hydrate(data);
    }

    this.CreatedAt = this.CreatedAt ?? DateTime.now();
    this.Name = this.constructor.name;
  }

  public hydrate(payload: any) {
    Object.assign(this, payload);

    // a message that travelled as JSON brings an ISO string
    const createdAt: unknown = this.CreatedAt;
    if (typeof createdAt === 'string') {
      this.CreatedAt = DateTime.fromISO(createdAt);
    }

    if (this.Headers) {
      this.Headers = { ...this.Headers };
    }
  }
}

/**
 * events provides a simple observer implementation, allowing you to subscribe and listen
 * for various events that occur in your application. Events serve as a great way to decouple
 * various aspects of your application, since a single event can have multiple listeners that do not depend on each other.
 *
 * we can register multiple listeners for a single event and the event helper will dispatch the event to all of its registered
 * listeners without us calling them explicitly. where in case of Jobs we would have to call them each one explicitly.
 */
export abstract class QueueEvent extends QueueMessage {
  constructor(data?: any) {
    super(data);

    this.Type = QueueMessageType.Event;
  }

  public static async emit<T extends typeof QueueMessage>(this: T, val: Partial<InstanceType<T>>, options?: IMessageOptions): Promise<void> {
    const message = {
      ...val,
      Type: QueueMessageType.Event,
      CreatedAt: val.CreatedAt ?? DateTime.now(),
      Name: this.name,
      ...options,
    } as IQueueMessage;

    // partial of queue job always is queue message
    await ev(message);
  }
}

/**
 * Optional richer progress metadata a job may report alongside the numeric
 * percentage - persisted to the job model and exposed by queue-http-progress.
 */
export interface IJobProgressMeta {
  /** Short phase label, e.g. `loading`, `rendering`. */
  phase?: string;
  /** Human-facing status message. */
  message?: string;
}

/**
 * Progress reporter passed to {@link QueueJob.execute}. Call with a 0-100
 * percentage; the optional `meta` carries a phase label / message. Jobs that
 * only report a percentage can ignore `meta`.
 */
export type JobProgressCallback = (p: number, meta?: IJobProgressMeta) => Promise<void>;

/**
 * Context passed to {@link QueueJob.onFailed} describing the failed attempt.
 */
export interface IJobFailureContext {
  /** The attempt number that just failed ( 1-based ). */
  attempt: number;
  /** The total allowed executions ( retries + 1 ). */
  maxAttempts: number;
  /** True when this failure exhausted the retries and the job was marked dead. */
  isFinal: boolean;
  /** The failed job's JobId. */
  jobId: string;
}

/**
 * One listener gets a job, even if several wait for it. Delivery is at least once, so `execute()` can run again.
 * Usually used for single method call or time consuming tasks, that need to checked for result and tracked
 *
 * Job results are preserved
 */
export abstract class QueueJob extends QueueMessage implements IQueueJob {
  public JobId: string;

  /**
   * Retry count on job failure
   */
  public RetryCount: number;

  constructor() {
    super();

    this.Type = QueueMessageType.Job;
    this.Persistent = true;
  }

  public abstract execute(progress: JobProgressCallback): Promise<unknown>;

  /**
   * Called by the consumer after a failed execute(); isFinal=true when the job was marked dead.
   * Must not throw - errors are logged and swallowed. Override to react to failures ( e.g. send an
   * alert on the final attempt ). No-op by default.
   */
  public async onFailed(_err: unknown, _ctx: IJobFailureContext): Promise<void> {}

  /**
   * Emit (enqueue) this job. Returns the generated JobId so the caller can track
   * the job's progress / status (e.g. via queue-http-progress `:jobId/status`).
   */
  public static async emit<T extends typeof QueueMessage>(this: T, val: Partial<InstanceType<T>>, options?: IMessageOptions): Promise<string | undefined> {
    const message = {
      // jobs must not be lost by default - persist unless the caller opts out.
      // ( val / options below can still override this )
      Persistent: true,
      ...val,
      Type: QueueMessageType.Job,
      CreatedAt: val.CreatedAt ?? DateTime.now(),
      Name: this.name,
      ...options,
    } as IQueueMessage;

    // partial of queue job always is queue message
    return ev(message);
  }
}

export abstract class QueueClient extends AsyncService implements IInstanceCheck, IMappableService {
  @Logger('queue')
  protected Log: Log;

  @Config('queue.routing')
  protected Routing: IQueueMessageRoutingOptions;

  @Config('queue.default')
  protected DefaultConnection: string;

  @Config('app.name')
  protected AppName: string;

  @Config('process.env.APP_ENV')
  protected AppEnv: string;

  /** Set by a transport as the first step of its `dispose()`. */
  protected Disposing = false;

  private clientId: string | undefined;

  public get Name(): string {
    return this.Options.name;
  }

  /**
   * The name this connection gives the broker: `clientId` of the entry, else `<app.name>-<APP_ENV>-<name>`.
   * Read once: a late socket event still logs it when the container and its configuration are gone.
   */
  public get ClientId(): string {
    return (this.clientId ??= this.buildClientId());
  }

  public get ServiceName() {
    return this.Options.name;
  }

  constructor(public Options: IQueueConnectionOptions) {
    super();
  }

  /** A disposed client is not handed out again: the container builds a new one for its name. */
  public __checkInstance__(creationOptions: any): boolean {
    return !this.Disposing && this.Options.name === creationOptions[0].name;
  }

  protected buildClientId(): string {
    return this.Options.clientId ?? `${this.AppName}-${this.AppEnv}-${this.Options.name}`;
  }

  /**
   *
   * Dispatches a message to the broker.
   *
   * Delivery-guarantee contract: the returned promise MUST resolve only once the broker has
   * taken custody of the message ( AMQP publisher confirm / STOMP RECEIPT frame ), so callers
   * emitting persistent Jobs get an at-least-once guarantee. Fire-and-forget publishing is only
   * acceptable for non-persistent Events.
   *
   * @param event - message to dispatch
   */
  public abstract emit(event: IQueueMessage): Promise<void>;

  /**
   *
   * Subscribes to ALL channels that event is assignet to in routing table
   *
   */
  public abstract subscribe(event: Constructor<QueueMessage>, callback: (e: IQueueMessage) => Promise<void>, subscriptionId?: string, durable?: boolean): Promise<void>;

  /**
   * Subscribes for specific channel in queue server
   *
   * @param channel - specified channel to subscribe
   * @param callback - callback executet when message arrives
   * @param subscriptionId - id to identify subscription when using durable events
   * @param durable - is durable event ?
   */
  public abstract subscribe(channel: string, callback: (e: IQueueMessage) => Promise<void>, subscriptionId?: string, durable?: boolean): Promise<void>;

  public abstract unsubscribe(event: Constructor<QueueMessage>, removeDurable?: boolean): void;
  public abstract unsubscribe(channel: string, removeDurable?: boolean): void;

  /**
   *
   * Gets dead-letter channel for message from routing table or connection default if non is set.
   * Used by transports to redirect messages that failed processing so they don't block the queue.
   *
   * @param event - event/job to check
   * @returns the dead-letter channel, or undefined if none is configured
   */
  public getDeadLetterChannelForMessage(event: IQueueMessage | Constructor<QueueMessage>): string | undefined {
    return this.getRouteOption(event, 'deadLetterChannel') || this.Options.defaultQueueDeadLetterChannel;
  }

  /** Routing-level default retry count for a job, or undefined when none is configured. */
  public getMaxRetriesForMessage(event: IQueueMessage | Constructor<QueueMessage>): number | undefined {
    return this.getRouteOption(event, 'maxRetries');
  }

  /** The first own routing entry of the message that declares `key`. */
  public getRouteOption<K extends keyof IMessageRoutingOption>(event: IQueueMessage | Constructor<QueueMessage>, key: K): IMessageRoutingOption[K] | undefined {
    const rOption = this.Routing?.[this.messageName(event)];
    const entries: (string | IMessageRoutingOption | undefined)[] = _.isArray(rOption) ? this.ownRouteItems(rOption) : [rOption];
    for (const entry of entries) {
      if (entry && !_.isString(entry) && entry[key] !== undefined) return entry[key];
    }
    return undefined;
  }

  /**
   *
   * Gets event channel from routing table or default if non is set
   *
   * @param event - event to check
   * @throws InvalidArgument when the route names no channel and the connection has no default for this message type
   */
  public getChannelForMessage(event: IQueueMessage | Constructor<QueueMessage>): string[] {
    const options = Reflect.getMetadata('queue:options', event);
    const eName = this.messageName(event);
    const isJob = (event as IQueueMessage).Type ? (event as IQueueMessage).Type === QueueMessageType.Job : options ? options.type === 'job' : false;
    const defaultChannel = (): string => {
      const channel = isJob ? this.Options.defaultQueueChannel : this.Options.defaultTopicChannel;
      if (!channel) {
        throw new InvalidArgument(`No channel for ${eName} on connection ${this.Options.name}: set the channel of its queue.routing entry, or ${isJob ? 'defaultQueueChannel' : 'defaultTopicChannel'} of the connection`);
      }
      return channel;
    };
    const rOption = this.Routing?.[eName];

    if (!rOption) {
      this.Log.warn({ eventName: eName }, 'No routing for event ${eventName} found, using default channel');
      return [defaultChannel()];
    }

    if (_.isString(rOption)) {
      return [rOption];
    }

    if (_.isArray(rOption)) {
      return _.uniq(this.ownRouteItems(rOption).map((x) => (_.isString(x) ? x : x.channel) || defaultChannel()));
    }

    return [rOption.channel || defaultChannel()];
  }

  /**
   * Whether a rejected event handler leads to a later redelivery instead of an ack. Event dedup refuses a connection
   * without it, because it would drop a duplicate that arrived while the first copy was still being handled.
   */
  public get RedeliversFailedEvents(): boolean {
    return false;
  }

  protected messageName(event: IQueueMessage | Constructor<QueueMessage>): string {
    return (event as IQueueMessage).Name ?? (event as Constructor<QueueMessage>).name ?? event.constructor.name;
  }

  /**
   * Items of an array route that belong to this connection. A string item, or one without
   * `connection`, belongs to `queue.default`, as in {@link QueueService.getConnectionsForMessage}.
   */
  protected ownRouteItems(items: string[] | IMessageRoutingOption[]): (string | IMessageRoutingOption)[] {
    return (items as (string | IMessageRoutingOption)[]).filter((x) => ((_.isString(x) ? undefined : x.connection) ?? this.DefaultConnection) === this.Name);
  }
}

export interface IQueueMessageRoutingOptions {
  [key: string]: string | IMessageRoutingOption | string[] | IMessageRoutingOption[];
}

export interface IQueueConfiguration {
  default: string;
  /**
   * Message routing eg. where event/job with given type ( name ) will be send to
   * eg. job Email will be sent to /task/mails channel in broker
   * If no routing for message is provided, it will be sent to default one.
   *
   * Also here deat letter channel for message can be configured
   *
   * Message can be router in multiple destinations
   */
  routing: IQueueMessageRoutingOptions;
  connections: IQueueConnectionOptions[];

  /**
   * Skip re-executing a job whose {@link JobModel} is already in a terminal state
   * ( `success` or `dead` ). Messaging is at-least-once, so duplicates happen on
   * consumer crash and on broker failover - dedup keeps jobs idempotent. A repeating job
   * ( `ScheduleCron`, `SchedulePeriod`, `ScheduleRepeat` ) is never skipped: its repeats share one JobId.
   *
   * Defaults to `true`.
   */
  deduplicate: boolean;

  /**
   * Suppress duplicate deliveries of an event per named subscription ( `subscriptionId` ), keyed by MessageId, through
   * `@spinajs/idempotency`. Off by default; `deduplicate: false` turns it off too. Handling stays at-least-once:
   * see docs/queue/12-event-deduplication.md.
   */
  deduplicateEvents: boolean;

  /** How long a handled event's MessageId is remembered. Default '7d'. */
  deduplicateTtl: string | number;

  /**
   * Automatic cleanup of old tracked jobs ( {@link JobModel} rows ) so the table doesn't
   * grow unbounded. Disabled by default - opt in to avoid silently deleting data.
   */
  retention: IQueueRetentionOptions;

  /** Transactional outbox; off by default. See docs/queue/10-outbox.md. */
  outbox: IQueueOutboxConfig;

  /**
   * Throttling of job progress persistence, so a chatty job that reports progress
   * frequently doesn't hammer the DB with a write per callback.
   */
  progress: IQueueProgressOptions;
}

export interface IQueueProgressOptions {
  /**
   * Minimum progress delta ( % ) between throttled DB writes. Default `5`.
   */
  minDelta: number;

  /**
   * Minimum time ( ms ) between throttled DB writes. Default `1000`.
   */
  minInterval: number;
}

export interface IQueueRetentionOptions {
  /**
   * DI service name of the {@link JobRetentionService} implementation that runs the purge.
   * Selected via {@link AutoinjectService}; defaults to `DefaultJobRetentionService`.
   */
  service: string;

  /**
   * Turn the periodic purge on. Default `false`.
   */
  enabled: boolean;

  /**
   * Age in milliseconds after which a purged job is deleted ( based on CreatedAt ).
   */
  maxAge?: number;

  /**
   * Which statuses to purge. Defaults to terminal statuses ( success / error / dead ).
   */
  statuses?: string[];

  /**
   * How often ( ms ) to run the purge. Default 1 hour.
   */
  interval: number;
}

/**
 * Runs the periodic cleanup of tracked jobs ( {@link JobModel} rows ) so the table doesn't grow
 * unbounded. The concrete implementation is selected by config ( `queue.retention.service` ) and
 * injected into the {@link QueueService} via {@link AutoinjectService}. Because it is an
 * {@link AsyncService}, DI runs `resolve()` on injection ( where the periodic purge is started )
 * and `dispose()` on teardown ( where it is stopped ).
 */
export abstract class JobRetentionService extends AsyncService implements IMappableService {
  constructor(public Options: IQueueRetentionOptions) {
    super();
  }

  public get ServiceName(): string {
    return this.Options.service;
  }

  /**
   * Deletes tracked jobs ( {@link JobModel} rows ) created before `olderThan` in one of `statuses`.
   * Used by the periodic purge and available for manual cleanup.
   *
   * @param olderThan - delete jobs created before this moment
   * @param statuses - which statuses to purge ( defaults to terminal: success / error / dead )
   * @returns number of deleted rows
   */
  public abstract purgeJobs(olderThan: DateTime, statuses?: string[]): Promise<number>;
}

export interface DeliveryBackoff {
  kind: 'fixed' | 'exponential';
  delayMs: number;
  maxDelayMs?: number;
}

export interface IMessageRoutingOption {
  channel?: string;
  deadLetterChannel?: string;
  connection?: string;

  /**
   * Default retry count for jobs routed here that carry no `RetryCount` of their own.
   * An explicit `RetryCount` on the job always wins.
   * Honoured by every transport that executes the delivery decision; the first routing entry that declares it applies.
   */
  maxRetries?: number;

  /** Delay between retries of messages routed here; default exponential on the connection's `retryDelay`. */
  backoff?: DeliveryBackoff;

  /** What a failed event handler leads to: 'drop' (the default) acks it, 'retry' retries it like a job, into the failing subscriber only. */
  onEventFailure?: 'drop' | 'retry';

  /** SQS FIFO: the message field whose value is the MessageGroupId. A route to a `.fifo` queue needs it. */
  groupBy?: string;
}

export interface IQueueConnectionOptions {
  /**
   * Class name of the registered {@link QueueClient} that serves this connection.
   */
  service: string;

  name: string;
  clientId?: string;
  login?: string;
  password?: string;
  host?: string;
  port?: number;
  queue?: string;
  options?: any;

  /**
   * Default topic ( events ) channel in broker
   * If no routing for specified event is provided
   * it will be send to this channel
   */
  defaultTopicChannel?: string;

  /**
   * Default queue ( job ) channel in broker
   * If no routing for specified job is provided
   * it will be send to this channel
   */
  defaultQueueChannel?: string;

  /**
   * If job fails at client side and we dont send ack
   * broker will try to send job again ( and probably will fail again )
   * In such event, it will reschedule job to deat letter queue for further processing
   * and for unblocking source queue
   */
  defaultQueueDeadLetterChannel?: string;

  /**
   * Delay in milliseconds before the transport tries to reconnect after a dropped connection.
   */
  reconnectDelay?: number;

  /**
   * Incoming heartbeat interval in milliseconds ( 0 to disable ).
   */
  heartbeatIncoming?: number;

  /**
   * Outgoing heartbeat interval in milliseconds ( 0 to disable ).
   */
  heartbeatOutgoing?: number;

  /**
   * How long ( ms ) to wait for the initial connection before giving up.
   */
  connectionTimeout?: number;

  /**
   * How long ( ms ) to wait for a broker delivery receipt when emitting a message.
   */
  receiptTimeout?: number;

  /**
   * When true, the transport's low-level protocol chatter ( eg. stompjs debug output )
   * is logged at `debug` level instead of `trace`, so it shows up with a typical
   * non-local logger configuration.
   */
  debug?: boolean;

  /**
   * Base delay ( ms ) for retry backoff when a job fails and is rescheduled.
   * Transports may apply exponential backoff based on this value. 0 means retry immediately.
   */
  retryDelay?: number;

  /**
   * How long ( ms ) `dispose()` waits for handlers that are still running before it closes the connection. The broker
   * delivers the messages of those that take longer again. Default 10000, as `http.shutdownTimeout`; 0 does not wait.
   */
  shutdownTimeout?: number;

  /**
   * Optional DI service name resolving to an {@link IQueueCredentialsProvider}.
   * When set, the transport asks it for credentials right before each ( re )connect,
   * allowing rotating secrets / token based authentication.
   */
  credentialProvider?: string;
}

/**
 * Provides connection credentials on demand ( e.g. rotating secrets, short lived tokens ).
 * Resolved from DI by the name set in {@link IQueueConnectionOptions.credentialProvider}.
 */
export interface IQueueCredentialsProvider {
  getCredentials(options: IQueueConnectionOptions): Promise<{ login?: string; passcode?: string }>;
}

/** Options of the static `emit()`, copied over the message: a field written out as `undefined` replaces its value too. */
export interface IMessageOptions {
  Persistent?: boolean;

  Priority?: number;

  /**
   * The time in milliseconds that a message will wait before being scheduled to be delivered by the broker
   */
  ScheduleDelay?: number;

  /**
   * The time in milliseconds to wait after the start time to wait before scheduling the message again
   */
  SchedulePeriod?: number;

  /**
   * The number of times to repeat scheduling a message for delivery
   */
  ScheduleRepeat?: number;

  /**
   * Use a Cron entry to set the schedule
   */
  ScheduleCron?: string;
}
