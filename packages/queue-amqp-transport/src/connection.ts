import { InvalidArgument, UnexpectedServerError, isCrash } from '@spinajs/exceptions';
import { IQueueMessage, IQueueJob, QueueClient, QueueHeaders, QueueMessage, QueueMessageType, decideDelivery, parseQueueMessage, resolveDeliveryPolicy, retryCountOf, unparseableMessage, withoutTransportHeaders, type DeliveryDecision } from '@spinajs/queue';
import amqp, { Channel, ChannelModel, ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import _ from 'lodash';
import { OptionsSchema } from '@spinajs/configuration';
import { Constructor, Injectable, PerInstanceCheck } from '@spinajs/di';
import { BackoffType, ResiliencePipeline, ResiliencePipelineBuilder, hasBrokenUserinfo, isHostName, loggableEndpoint, loggableReason, redactSecrets } from '@spinajs/util';
import { isIPv6 } from 'net';
import { AMQP_CONNECTION_OPTIONS_SCHEMA, type IAmqpConnectionOptions } from './options.js';

const FORCED_DELAY_FLOOR_MS = 250;
const FORCED_DELAY_CEILING_MS = 86_400_000;
const RETRY_QUEUE_MIN_EXPIRY_MS = 60_000;
const REFUSED_COPY_HOLD_MIN_MS = 1000;
const REFUSED_COPY_HOLD_MAX_MS = 60_000;

/** A forced delay is arbitrary. Rounded up to 250 ms * 2^n, it gives a work queue a handful of retry queues, not one per millisecond. */
export function forcedDelayBucket(delayMs: number): number {
  let bucket = FORCED_DELAY_FLOOR_MS;
  while (bucket < delayMs && bucket < FORCED_DELAY_CEILING_MS) bucket *= 2;
  return bucket;
}

/** Connection tuning keys that amqplib reads only from the connect target, never from socket options. */
const CONNECT_TUNING_OPTIONS = ['heartbeat', 'frameMax', 'locale'];

function parsedUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

/** For AMQP the url path is the vhost, a broker setting rather than a token, so it is printed as written. */
function loggableBroker(target: string): string {
  const url = parsedUrl(target);
  if (url === undefined) return loggableEndpoint(target);
  if (hasBrokenUserinfo(url)) return '<not a URL>';
  return `${loggableEndpoint(`${url.protocol}//${url.host}`)}${url.pathname}`;
}

/** A name with several addresses (the default `localhost`) fails with an AggregateError whose own message is empty. */
function connectFailureText(err: unknown): unknown {
  if (err instanceof AggregateError && err.message === '') {
    const inner: unknown[] = err.errors;
    return inner.map((e) => (e instanceof Error ? e.message : String(e))).join('; ');
  }
  return err instanceof Error ? err.message : err;
}

const BROKEN_USERINFO = "the host url has an '@' after the host: percent-encode a '/', '?', '#' or '@' in its userinfo, vhost or query";

const SCHEMELESS_USERINFO = "the host has an '@' but no scheme: write it as amqp://user:password@broker/vhost, or set login / password";

const SCHEMELESS_NOT_A_HOST = 'set host to the broker name or IP address alone (no port or brackets: the port goes in port, the vhost in options.vhost), or write it as an amqp:// URL';

/** A connect failure with only its class, code and a message that cannot repeat the credentials of a url host. */
function loggableConnectError(err: unknown, host: string | undefined, password: string | undefined): Error {
  // a bare host name given as the endpoint would have every mention of it replaced by '<not a URL>'
  const endpoint = host?.includes('://') ? host : '';
  const url = parsedUrl(endpoint);
  // the client dialed pieces of the userinfo as host and port, and its messages quote them at any length
  const reason = url !== undefined && hasBrokenUserinfo(url) ? BROKEN_USERINFO : loggableReason(connectFailureText(err), endpoint);
  const error = new Error(redactSecrets(reason, [password]));
  error.name = err instanceof Error ? err.name : 'Error';
  const code = err instanceof Error && 'code' in err ? err.code : undefined;
  return typeof code === 'string' || typeof code === 'number' ? Object.assign(error, { code }) : error;
}

interface ISubscriptionHandler {
  /** Message class the handler was subscribed for; undefined for a raw channel subscription. */
  owner?: Constructor<QueueMessage>;
  callback: (e: IQueueMessage) => Promise<void>;
  /** Every topic of the `subscribe()` call the handler came with. */
  topics: string[];
}

/**
 * Everything needed to re-establish a subscription after a reconnect. amqplib consumers do not
 * survive a dropped connection, so we keep descriptors and replay them on every (re)connect.
 */
interface ISubscriptionDescriptor {
  channel: string;
  /** Runs every handler of the subscription; one broker consumer serves all of them. */
  callback: (e: IQueueMessage) => Promise<void>;
  handlers: ISubscriptionHandler[];
  subscriptionId?: string;
  durable: boolean;
  /** Runtime state - refreshed on every (re)connect. */
  consumerTag?: string;
  queue?: string;
  /** The last start of the consumer. Until it settles, `consumerTag` and `queue` are missing or of the previous connection. */
  started?: Promise<void>;
}

interface IPendingEmit {
  message: IQueueMessage;
  resolve: () => void;
  reject: (err: unknown) => void;
}

type RetryDecision = Extract<DeliveryDecision, { action: 'retry' }>;

interface IRefusedRetry {
  refusals: number;
  decision: RetryDecision;
}

interface IPendingDeadLetter {
  dlq: string;
  headers: Record<string, string>;
  refusals: number;
}

@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema(AMQP_CONNECTION_OPTIONS_SCHEMA)
export class AmqpQueueClient extends QueueClient {
  declare public Options: IAmqpConnectionOptions;

  protected Connection: ChannelModel;

  /** Confirm channel used for publishing so emit() resolves only after a broker ack. */
  protected PublishChannel: ConfirmChannel;

  /** Separate channel for consumers so publisher back-pressure cannot stall consumer acks. */
  protected ConsumeChannel: Channel;

  protected Subscriptions = new Map<string, ISubscriptionDescriptor>();

  // destinations already declared on the broker, so we assert each one only once per connection
  // ( assert is a network round-trip ). Cleared on reconnect because channels are recreated.
  protected AssertedQueues = new Set<string>();
  protected AssertedExchanges = new Set<string>();
  protected AssertedRetryQueues = new Set<string>();

  /** Messages emitted while disconnected - flushed on (re)connect. */
  protected PendingEmits: IPendingEmit[] = [];

  protected Connected = false;

  private disposal: Promise<void> | undefined;

  // the promise the last resolve() returned; while a connection is open, opening or about to be reopened, a second
  // resolve() returns it
  protected Resolving: Promise<void> | undefined;

  // true while connect() runs, for the first connect and for every reconnect
  protected Connecting = false;

  // set by the first connect() that completed: from then on the reconnect loop owns the connection until dispose()
  protected HasConnected = false;
  protected ReconnectTimer?: ReturnType<typeof setTimeout>;

  /**
   * Dead letters the broker refused, by message id. A redelivery of one is dead-lettered again without running the
   * handler: a job's tracking row is `dead` by then, and the queue would ack it without writing the dead letter.
   */
  protected PendingDeadLetters = new Map<string, IPendingDeadLetter>();
  protected RequeueTimers = new Set<ReturnType<typeof setTimeout>>();

  /**
   * Refused retry copies in a row, by queue and message id, with the decision the copy carried. The hold before the next
   * requeue grows with them, and a redelivery replays the decision instead of running the handler: the copy's
   * `x-retry-count` was never written, so a second run would count against the job row only.
   */
  protected RefusedRetries = new Map<string, IRefusedRetry>();

  /** Publisher-side resilience: time-bound + retry each publish so transient broker hiccups
   * don't lose an emit. Safe against the resulting duplicates because consumers dedupe by JobId. */
  protected EmitPipeline: ResiliencePipeline<void> = this.buildEmitPipeline();

  protected get TopicPrefix() {
    return this.Options.options.topicPrefix;
  }

  protected get ReconnectDelay() {
    return this.Options.reconnectDelay;
  }

  protected get Prefetch() {
    return this.Options.options.prefetch;
  }

  /** The broker as logs and errors print it: scheme, host, port and vhost, never the userinfo or the query of a url host. */
  protected get LoggableBroker(): string {
    const { host } = this.Options;
    if (host.includes('://')) return loggableBroker(host);
    // read from the options, not from connectOptionsFromFields(): a subclass may look a secret up there
    const { vhost } = this.Options.options;
    const path = vhost !== '/' ? `/${encodeURIComponent(vhost)}` : '';
    return loggableBroker(`amqp://${isIPv6(host) ? `[${host}]` : host}:${this.Options.port ?? 5672}${path}`);
  }

  public get IsConnected() {
    return this.Connected;
  }

  /** @param options - an entry `checkOptions()` accepted: the client has no defaults of its own */
  constructor(options: IAmqpConnectionOptions) {
    super(options);
  }

  public async resolve() {
    // a disposed connection stays disposed: the container builds a new instance for the name
    if (this.Disposing) {
      throw new UnexpectedServerError(`Queue connection ${this.Options.name} is disposed`);
    }

    // one connection per client: a second resolve() while a connection is open, opening or about to be reopened
    // returns the first outcome instead of opening another, which the reconnect would orphan with its own consumers
    if (this.Resolving !== undefined && (this.Connected || this.Connecting || this.ReconnectTimer !== undefined || this.HasConnected)) {
      return this.Resolving;
    }
    this.Resolving = this.connect();
    return this.Resolving;
  }

  /**
   * Creates the underlying amqplib connection. Isolated as a seam so tests can inject a fake
   * broker without a real server ( mirrors the STOMP transport's createClient seam ).
   */
  protected createConnection(url: string | Options.Connect, socketOptions: Record<string, unknown>): Promise<ChannelModel> {
    return amqp.connect(url as any, socketOptions);
  }

  /**
   * Builds the amqplib connection target from the configured options.
   *
   * A url-style host ( `amqp://.../vhost` ) is parsed into an explicit {@link Options.Connect}
   * object rather than passed as a raw string, so every setting - crucially the credentials - is a
   * clear field instead of being buried in the url. amqplib derives credentials for a *string* url
   * only from the url's own userinfo, which is why the discrete `login` / `password` config fields
   * were previously ignored for a url host. Credentials embedded in the url still win; the config
   * fields are the fallback when the url carries none ( matching amqplib's own precedence ).
   */
  protected buildConnectionTarget(): Options.Connect {
    const { host } = this.Options;

    // discrete-fields host ( no scheme ) - build straight from the individual config fields
    if (!host.includes('://')) {
      // dialled, the whole value, userinfo, port or path included, would go to the resolver as a host name
      if (!isHostName(host)) {
        throw new InvalidArgument(`Queue connection ${this.Options.name} has a host that is not a host name: <not a URL>; ${host.includes('@') ? SCHEMELESS_USERINFO : SCHEMELESS_NOT_A_HOST}`);
      }
      return this.connectOptionsFromFields(host);
    }

    // dialled anyway, the whole value or a piece of its userinfo would go to the resolver as a host name
    const parsed = parsedUrl(host);
    if (parsed === undefined || hasBrokenUserinfo(parsed)) {
      const hint = parsed === undefined ? '' : `; ${BROKEN_USERINFO}`;
      throw new InvalidArgument(`Queue connection ${this.Options.name} has a host that is not a URL: ${this.LoggableBroker}${hint}`);
    }

    const protocol = parsed.protocol.replace(/:$/, '') || 'amqp';

    // amqplib treats the url's credentials as authoritative when it carries either field; only when
    // it carries neither do we fall back to the login / password config fields.
    const urlHasCredentials = parsed.username !== '' || parsed.password !== '';

    const target: Options.Connect = {
      ...this.connectTuningFromOptions(),
      protocol,
      // strip IPv6 brackets - amqplib uses hostname verbatim as the socket host in object mode
      hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
      port: parsed.port ? Number(parsed.port) : this.Options.port ?? (protocol === 'amqps' ? 5671 : 5672),
      username: urlHasCredentials ? decodeURIComponent(parsed.username) : this.Options.login,
      password: urlHasCredentials ? decodeURIComponent(parsed.password) : this.Options.password,
      // keep the vhost percent-encoded - amqplib unescapes it exactly once ( decoding here too would
      // double-decode, eg. %2f -> / -> wrong vhost ). An empty path keeps the broker default.
      vhost: parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.slice(1) : '/',
    };

    // connection tuning params live in the url query string in string-mode; carry the ones amqplib
    // understands over so switching to object-mode does not silently drop them.
    const heartbeat = parsed.searchParams.get('heartbeat');
    const frameMax = parsed.searchParams.get('frameMax');
    const locale = parsed.searchParams.get('locale');
    if (heartbeat !== null) target.heartbeat = Number(heartbeat);
    if (frameMax !== null) target.frameMax = Number(frameMax);
    if (locale !== null) target.locale = locale;

    return target;
  }

  /** Connect-options object built from the discrete `host` / `port` / `login` / `password` fields. */
  protected connectOptionsFromFields(hostname: string): Options.Connect {
    return {
      protocol: 'amqp',
      hostname,
      port: this.Options.port ?? 5672,
      username: this.Options.login,
      password: this.Options.password,
      vhost: this.Options.options.vhost,
      ...this.connectTuningFromOptions(),
    };
  }

  /** `heartbeat` / `frameMax` / `locale` from `options`; amqplib ignores them as socket options. */
  protected connectTuningFromOptions(): Partial<Options.Connect> {
    return _.pick(this.Options.options, CONNECT_TUNING_OPTIONS);
  }

  /** The queue service and the container both dispose a client: a second call returns the promise of the first. */
  public dispose(): Promise<void> {
    return (this.disposal ??= this.closeConnection());
  }

  protected async closeConnection(): Promise<void> {
    this.Log.info({ connection: this.Options.name }, 'Disposing queue connection ${connection} ...');

    this.Disposing = true;
    if (this.ReconnectTimer) {
      clearTimeout(this.ReconnectTimer);
      this.ReconnectTimer = undefined;
    }
    // closing the consume channel hands every held delivery back to the broker
    this.RequeueTimers.forEach((t) => clearTimeout(t));
    this.RequeueTimers.clear();

    const pending = this.PendingEmits;
    this.PendingEmits = [];
    pending.forEach((p) => p.reject(this.disposedError()));

    await this.closeChannel(this.PublishChannel);
    await this.closeChannel(this.ConsumeChannel);

    try {
      if (this.Connection) {
        await this.Connection.close();
      }
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.name }, 'Error while closing AMQP connection for ${connection}');
    }

    this.Connected = false;
    this.Subscriptions.clear();

    this.Log.success({ connection: this.Options.name }, 'AMQP connection ${connection} disposed');
  }

  /**
   * Establishes the connection + channels, then replays subscriptions and flushes buffered emits.
   * Called on initial resolve and on every reconnect.
   */
  protected async connect() {
    // first, before any await: a second resolve() in the same tick must see it
    this.Connecting = true;
    try {
      this.Log.info({ host: this.LoggableBroker, clientId: this.ClientId }, 'Connecting to AMQP queue at ${host} with client-id: ${clientId} ...');

      // channels are recreated - forget what the previous ( dead ) channels had asserted
      this.AssertedQueues.clear();
      this.AssertedExchanges.clear();
      this.AssertedRetryQueues.clear();

      // declared outside the try so the error can mask the password actually sent, a subclass's secret lookup included
      let target: Options.Connect | undefined;
      try {
        // resolve the connection target from config. A url-style host is parsed into an explicit
        // Options.Connect object ( see buildConnectionTarget ) so the credentials and every other
        // setting are clear fields instead of being hidden inside a url string.
        target = this.buildConnectionTarget();

        this.Connection = await this.createConnection(target, {
          clientProperties: { connection_name: this.ClientId },
          ...this.Options.options,
        });
      } catch (err) {
        if (target === undefined && err instanceof InvalidArgument) throw err;
        throw new UnexpectedServerError(`Cannot connect to AMQP queue server at ${this.LoggableBroker}`, loggableConnectError(err, this.Options.host, target?.password));
      }

      // dispose() ran while the connection was opening: it could not close this one, and nothing else would
      if (this.Disposing) {
        const late = this.Connection;
        // amqplib re-emits a socket error during the close handshake as 'error': unheard, it is an uncaught exception.
        // The rejected close() below logs it.
        late.on('error', () => undefined);
        await late.close().catch((closeErr) => {
          this.Log.warn({ error: closeErr, connection: this.Options.name }, 'Error while closing AMQP connection for ${connection}');
        });
        throw new UnexpectedServerError(`Queue connection ${this.Options.name} was disposed before it connected`);
      }

      this.Connection.on('error', (err) => {
        this.Log.error({ error: err, clientId: this.ClientId, connection: this.Options.name }, 'AMQP connection error, client-id: ${clientId}, name: ${connection}');
      });

      this.Connection.on('close', () => {
        this.onConnectionLost();
      });

      try {
        // confirm channel for publishing ( emit() waits for the broker ack ), plain channel for consuming
        this.PublishChannel = await this.Connection.createConfirmChannel();
        this.ConsumeChannel = await this.Connection.createChannel();
        this.watchChannel(this.PublishChannel);
        this.watchChannel(this.ConsumeChannel);

        // limit in-flight unacked messages per consumer. Defaults to 1 ( fair dispatch, mirrors STOMP
        // `activemq.prefetchSize: 1` ). Raise via options.prefetch to trade fairness for throughput.
        await this.ConsumeChannel.prefetch(this.Prefetch);

        this.Connected = true;
        this.Log.success({ clientId: this.ClientId }, 'Connected to AMQP broker, client-id: ${clientId}');

        await this.replaySubscriptions();
      } catch (err) {
        // the caller retries with a fresh connection, so this one must not stay open
        this.Connected = false;
        await this.Connection.close().catch((closeErr) => {
          this.Log.warn({ error: closeErr, connection: this.Options.name }, 'Error while closing AMQP connection for ${connection}');
        });
        throw err;
      }

      await this.flushPendingEmits();
      this.HasConnected = true;
    } finally {
      this.Connecting = false;
    }
  }

  /**
   * A broker-closed channel ( eg. PRECONDITION_FAILED, unknown delivery tag ) emits 'error', which
   * crashes the process when unhandled, and amqplib never reopens it.
   */
  protected watchChannel(channel: Channel | ConfirmChannel) {
    channel.on('error', (err) => {
      this.Log.error({ error: err, clientId: this.ClientId, connection: this.Options.name }, 'AMQP channel error, client-id: ${clientId}, name: ${connection}');
    });

    channel.on('close', () => {
      this.onChannelLost(channel);
    });
  }

  /**
   * Rebuilds a lost channel through a full reconnect, the one path that recreates both channels
   * and replays the consumers.
   */
  protected onChannelLost(channel: Channel | ConfirmChannel) {
    if (this.Disposing || !this.Connected || (channel !== this.PublishChannel && channel !== this.ConsumeChannel)) {
      return;
    }

    const connection = this.Connection;
    this.onConnectionLost();
    connection.close().catch(() => {
      // already closed when the whole connection dropped
    });
  }

  /**
   * Handles an unexpected connection drop by scheduling a reconnect ( unless we are disposing ).
   */
  protected onConnectionLost() {
    if (this.Disposing || !this.Connected) {
      return;
    }

    this.Connected = false;
    this.Log.warn({ connection: this.Options.name, reconnectDelay: this.ReconnectDelay }, 'AMQP connection ${connection} lost, scheduling reconnect in ${reconnectDelay}ms');
    this.scheduleReconnect();
  }

  protected scheduleReconnect() {
    if (this.ReconnectTimer || this.Disposing) {
      return;
    }

    this.ReconnectTimer = setTimeout(() => {
      this.ReconnectTimer = undefined;
      this.connect().catch((err) => {
        // dispose() ran during the reconnect: connect() closed the late connection, nothing is retried
        if (this.Disposing) return;
        this.Log.error({ error: err, connection: this.Options.name, reconnectDelay: this.ReconnectDelay }, 'AMQP reconnect for ${connection} failed. Retrying in ${reconnectDelay}ms');
        this.scheduleReconnect();
      });
    }, this.ReconnectDelay);
  }

  public async emit(message: IQueueMessage) {
    this.warnOnUnsupportedScheduling(message);

    if (this.Disposing) {
      throw this.disposedError();
    }

    // buffer while disconnected so callers can emit during a reconnect window
    if (!this.Connected) {
      return new Promise<void>((resolve, reject) => {
        this.PendingEmits.push({ message, resolve, reject });
      });
    }

    return this.publishMessage(message);
  }

  public async subscribe(channelOrMessage: string | Constructor<QueueMessage>, callback: (e: IQueueMessage) => Promise<void>, subscriptionId?: string, durable?: boolean): Promise<void> {
    const channels = _.isString(channelOrMessage) ? [channelOrMessage] : this.getChannelForMessage(channelOrMessage);

    const owner = _.isString(channelOrMessage) ? undefined : channelOrMessage;

    // refused before it is stored: every reconnect replays the stored subscriptions and would fail on this one
    if (durable && !subscriptionId && channels.some((c) => this.isTopic(c))) {
      throw new InvalidArgument('subscriptionId cannot be empty if using durable subscriptions');
    }

    const topics = channels.filter((c) => this.isTopic(c));
    if (subscriptionId && topics.length > 0) this.checkQueueTopics(subscriptionId, topics);

    // every channel is checked before any is registered, so a refused class leaves no handler behind
    for (const c of channels) {
      const registered = this.Subscriptions.get(this.subscriptionKey(c, subscriptionId))?.handlers.find((h) => h.owner === owner);
      if (registered && registered.callback !== callback) {
        throw new InvalidArgument(
          `${c} already has a handler on this connection, and a queue channel has one subscription: its consumers share the messages, they do not each get a copy. ` +
            `Use a topic with one subscriptionId per handler, or call both from one handler`,
        );
      }
    }

    for (const c of channels) {
      const key = this.subscriptionKey(c, subscriptionId);
      const existing = this.Subscriptions.get(key);

      // several message classes can share a channel ( eg. unrouted events on defaultTopicChannel ).
      // A second broker consumer on the same queue would get a round-robin share of the deliveries
      // and drop the ones meant for the other class, so all handlers share one consumer instead.
      if (existing) {
        if (!existing.handlers.some((h) => h.owner === owner)) {
          existing.handlers.push({ owner, callback, topics });
        }
        continue;
      }

      const descriptor: ISubscriptionDescriptor = {
        channel: c,
        handlers: [{ owner, callback, topics }],
        callback: async (e) => {
          for (const h of [...descriptor.handlers]) {
            await h.callback(e);
          }
        },
        subscriptionId,
        durable: !!durable,
      };
      this.Subscriptions.set(key, descriptor);

      descriptor.started = this.startConsumer(descriptor);
      await descriptor.started;
    }
  }

  public unsubscribe(channelOrMessage: string | Constructor<QueueMessage>, removeDurable?: boolean): void {
    const channels = _.isString(channelOrMessage) ? [channelOrMessage] : this.getChannelForMessage(channelOrMessage);
    const owner = _.isString(channelOrMessage) ? undefined : channelOrMessage;

    for (const c of channels) {
      for (const [key, sub] of this.Subscriptions) {
        if (sub.channel !== c) {
          continue;
        }

        if (owner) {
          sub.handlers = sub.handlers.filter((h) => h.owner !== owner);
          if (sub.handlers.length > 0) {
            continue;
          }
        }

        this.Subscriptions.delete(key);
        this.stopConsumer(sub, !!removeDurable);
      }
    }
  }

  /**
   * A subscription id names one broker queue. With other topics, the consumers of that queue would not know the same
   * classes, and each would ack the messages of a class it does not know.
   */
  private checkQueueTopics(subscriptionId: string, topics: string[]) {
    const other = [...this.Subscriptions.values()].find((s) => s.subscriptionId === subscriptionId && this.isTopic(s.channel) && s.handlers.some((h) => _.xor(h.topics, topics).length > 0));
    if (other) {
      throw new InvalidArgument(`subscriptionId ${subscriptionId} already names the queue of ${other.channel} on this connection, so ${topics.join(', ')} cannot use it: use one subscriptionId per topic`);
    }
  }

  /**
   * Topic subscriptions with different subscription ids use different broker queues; every other
   * subscription on a channel shares the channel's queue.
   */
  protected subscriptionKey(channel: string, subscriptionId?: string): string {
    return this.isTopic(channel) && subscriptionId ? `${channel}#${subscriptionId}` : channel;
  }

  /**
   * Cancels the consumer. The durable subscription queue is deleted only with `removeDurable`;
   * otherwise it keeps collecting messages while no consumer is attached ( same semantics as STOMP ).
   */
  protected stopConsumer(sub: ISubscriptionDescriptor, removeDurable: boolean) {
    Promise.resolve(sub.started)
      // whoever started the consumer reports the failure
      .catch(() => undefined)
      .then(async () => {
        const ch = this.ConsumeChannel;
        if (sub.consumerTag) await ch.cancel(sub.consumerTag);
        if (removeDurable && sub.durable && sub.queue && this.isTopic(sub.channel)) {
          await ch.deleteQueue(sub.queue);
        }
      })
      .catch((err) => {
        this.Log.warn({ error: err, channel: sub.channel }, 'Error while cancelling consumer for channel ${channel}');
      });
  }

  /**
   * Re-establishes every known subscription. Called after a (re)connect.
   */
  protected async replaySubscriptions() {
    for (const descriptor of this.Subscriptions.values()) {
      descriptor.started = this.startConsumer(descriptor);
      await descriptor.started;
    }
  }

  /**
   * Declares the queue for a subscription and starts consuming, wiring ack/nack + retry/dead-letter.
   */
  protected async startConsumer(descriptor: ISubscriptionDescriptor) {
    const c = descriptor.channel;
    // delivery tags are per channel, so a delivery is settled on the channel it came from even
    // after a reconnect has replaced this.ConsumeChannel
    const ch = this.ConsumeChannel;
    const queue = await this.assertSubscriptionQueue(c, descriptor.subscriptionId, descriptor.durable);
    descriptor.queue = queue;

    const { consumerTag } = await ch.consume(
      queue,
      (msg: ConsumeMessage | null) => {
        // null is delivered when the consumer is cancelled by the broker
        if (!msg) {
          return;
        }

        const pendingKey = this.pendingDeadLetterKey(queue, msg);
        const pending = pendingKey !== undefined ? this.PendingDeadLetters.get(pendingKey) : undefined;
        if (pending) {
          this.deadLetterRaw(msg, pending.dlq, c, pending.headers, ch, queue);
          return;
        }

        let qMessage: IQueueMessage;
        try {
          qMessage = parseQueueMessage(msg.content.toString(), msg.properties.headers, msg.properties.messageId as string | undefined);
        } catch (err) {
          this.Log.error({ error: err, channel: c }, 'Cannot parse incoming message on channel ${channel}, dead-lettering it');
          const stand = unparseableMessage();
          this.executeDecision(msg, stand, descriptor, decideDelivery(stand, 0, err, resolveDeliveryPolicy(this, stand)), ch);
          return;
        }

        const refused = pendingKey !== undefined ? this.RefusedRetries.get(pendingKey) : undefined;
        if (refused) {
          this.executeRetry(msg, qMessage, descriptor, refused.decision, ch);
          return;
        }

        // unsubscribed, but the broker delivers until it has confirmed the cancel
        if (descriptor.handlers.length === 0) {
          // a consumer started twice has a second tag that nobody kept, and would get the message back for ever
          ch.cancel(msg.fields.consumerTag).catch(() => undefined);
          this.requeueMessage(ch, msg);
          return;
        }

        descriptor.callback(qMessage).then(
          () => this.settleMessage(ch, msg, true),
          (err) => this.handleFailedMessage(msg, qMessage, descriptor, err, ch),
        );
      },
      { noAck: false },
    );

    descriptor.consumerTag = consumerTag;
    this.Log.success({ channel: c, durable: !!descriptor.durable }, 'Channel ${channel}, durable: ${durable} subscribed and ready to receive messages !');
  }

  /** A crash stands for a dead consumer: nothing is settled, and the broker redelivers when the channel closes. */
  protected handleFailedMessage(msg: ConsumeMessage, qMessage: IQueueMessage, descriptor: ISubscriptionDescriptor, err: unknown, consumeChannel: Channel = this.ConsumeChannel) {
    if (isCrash(err)) {
      this.Log.error({ error: err, channel: descriptor.channel, messageName: qMessage.Name }, 'The consumer of ${messageName} on ${channel} crashed; the delivery stays unsettled until the channel closes');
      return;
    }
    // whatever is consumed from a topic is decided as an event
    const subject = this.isTopic(descriptor.channel) ? { ...qMessage, Type: QueueMessageType.Event } : qMessage;
    const decision = decideDelivery(subject, retryCountOf(msg.properties.headers), err, resolveDeliveryPolicy(this, subject));
    this.executeDecision(msg, qMessage, descriptor, decision, consumeChannel);
  }

  protected executeDecision(msg: ConsumeMessage, qMessage: IQueueMessage, descriptor: ISubscriptionDescriptor, decision: DeliveryDecision, consumeChannel: Channel = this.ConsumeChannel) {
    switch (decision.action) {
      case 'ack':
        if (decision.dropped) this.Log.warn({ channel: descriptor.channel, messageName: qMessage.Name, reason: decision.reason }, 'Handler failed on channel ${channel}, dropping message ${messageName}. ${reason}');
        this.settleMessage(consumeChannel, msg, true);
        return;
      case 'retry':
        this.executeRetry(msg, qMessage, descriptor, decision, consumeChannel);
        return;
      case 'dead-letter':
        this.deadLetterRaw(msg, decision.channel, descriptor.channel, { ...decision.headers, [QueueHeaders.OriginalDestination]: descriptor.channel }, consumeChannel, descriptor.queue ?? descriptor.channel);
        return;
    }
  }

  /** Into a TTL queue that dead-letters back into the subscriber's own queue; acks the original once the broker confirmed. */
  protected async retryJob(msg: ConsumeMessage, qMessage: IQueueMessage, descriptor: ISubscriptionDescriptor, decision: Extract<DeliveryDecision, { action: 'retry' }>, consumeChannel: Channel = this.ConsumeChannel) {
    const workQueue = descriptor.queue ?? descriptor.channel;
    const durable = descriptor.durable || !this.isTopic(descriptor.channel);
    const delay = decision.forced ? forcedDelayBucket(decision.delayMs) : decision.delayMs;
    const retryQueue = await this.assertRetryQueue(workQueue, delay, durable);
    await this.publishWithConfirm('', retryQueue, msg.content, {
      persistent: durable,
      contentType: 'application/json',
      messageId: msg.properties.messageId as string | undefined,
      priority: msg.properties.priority,
      headers: { ...msg.properties.headers, ...decision.headers },
    });
    this.settleMessage(consumeChannel, msg, true);
    this.Log.warn({ messageName: qMessage.Name, channel: workQueue, attempt: decision.attempt, delay, reason: decision.headers[QueueHeaders.Error] }, '${messageName} failed on ${channel}, retry ${attempt} scheduled in ${delay}ms. ${reason}');
  }

  /** A nack without requeue drops the message on a queue that has no dead-letter exchange, so a delivery that must come back is requeued. */
  protected requeueMessage(channel: Channel, msg: ConsumeMessage) {
    try {
      channel.nack(msg, false, true);
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.name }, 'Cannot requeue message on a closed AMQP channel for ${connection}, the broker redelivers it');
    }
  }

  /**
   * Publishes the message to the dead-letter queue and acks the original once the broker confirmed. Without a
   * dead-letter queue the message is dropped ( acked ) with a warning: a poison message is never nack-looped.
   */
  protected deadLetterRaw(msg: ConsumeMessage, dlq: string | undefined, channel: string, headers: Record<string, string>, consumeChannel: Channel = this.ConsumeChannel, queue: string = channel) {
    const reason = headers[QueueHeaders.Error];

    if (!dlq) {
      this.Log.warn({ channel, reason }, 'Message failed on channel ${channel}, no dead-letter queue configured - dropping. ${reason}');
      this.settleMessage(consumeChannel, msg, true);
      return;
    }

    const key = this.pendingDeadLetterKey(queue, msg);
    this.assertQueue(this.ConsumeChannel, dlq)
      .then(() =>
        this.publishWithConfirm('', dlq, msg.content, {
          persistent: true,
          contentType: 'application/json',
          messageId: msg.properties.messageId as string | undefined,
          headers: { ...msg.properties.headers, ...headers },
        }),
      )
      .then(() => {
        if (key !== undefined) this.PendingDeadLetters.delete(key);
        this.settleMessage(consumeChannel, msg, true);
        this.Log.warn({ channel, deadLetterChannel: dlq, reason }, 'Message failed on channel ${channel}, routed to dead-letter ${deadLetterChannel}. ${reason}');
      })
      .catch((dlqErr) => {
        const refusals = (key !== undefined ? (this.PendingDeadLetters.get(key)?.refusals ?? 0) : 0) + 1;
        const delay = Math.min(REFUSED_COPY_HOLD_MIN_MS * 2 ** (refusals - 1), REFUSED_COPY_HOLD_MAX_MS);
        if (key !== undefined) this.rememberDeadLetter(key, { dlq, headers, refusals }, delay);
        this.Log.error({ error: dlqErr, deadLetterChannel: dlq, delay }, 'Failed to route message to dead-letter ${deadLetterChannel}, requeueing it in ${delay} ms');
        this.requeueLater(consumeChannel, msg, delay);
      });
  }

  /**
   * A nack without requeue would drop the message, and an immediate requeue would spin while the broker keeps refusing,
   * so the delivery is held for `delay`, which also holds its prefetch slot.
   */
  protected requeueLater(channel: Channel, msg: ConsumeMessage, delay: number) {
    this.later(delay, () => this.requeueMessage(channel, msg));
  }

  /** Forgotten when the requeued delivery has not come back within the longest hold: another consumer took it, or it is gone. */
  protected rememberDeadLetter(key: string, entry: IPendingDeadLetter, delay: number) {
    this.PendingDeadLetters.set(key, entry);
    this.later(delay + REFUSED_COPY_HOLD_MAX_MS, () => {
      if (this.PendingDeadLetters.get(key) === entry) this.PendingDeadLetters.delete(key);
    });
  }

  /** Publishes the retry copy; a refused copy is held, and its redelivery replays this decision. */
  protected executeRetry(msg: ConsumeMessage, qMessage: IQueueMessage, descriptor: ISubscriptionDescriptor, decision: RetryDecision, consumeChannel: Channel = this.ConsumeChannel) {
    this.retryJob(msg, qMessage, descriptor, decision, consumeChannel)
      .then(() => this.forgetRefusedRetry(descriptor, msg))
      .catch((retryErr) => {
        const delay = this.refusedRetryHold(descriptor, msg, decision);
        this.Log.error({ error: retryErr, messageName: qMessage.Name, channel: descriptor.channel, delay }, 'Failed to reschedule ${messageName} on ${channel}, requeueing it in ${delay} ms');
        this.requeueLater(consumeChannel, msg, delay);
      });
  }

  /** 1 s, 2 s, 4 s ... at most 60 s for each refused retry copy of the delivery in a row; forgotten like a refused dead letter. */
  protected refusedRetryHold(descriptor: ISubscriptionDescriptor, msg: ConsumeMessage, decision: RetryDecision): number {
    const key = this.pendingDeadLetterKey(descriptor.queue ?? descriptor.channel, msg);
    const refusals = (key !== undefined ? (this.RefusedRetries.get(key)?.refusals ?? 0) : 0) + 1;
    const delay = Math.min(REFUSED_COPY_HOLD_MIN_MS * 2 ** (refusals - 1), REFUSED_COPY_HOLD_MAX_MS);
    if (key !== undefined) {
      const entry = { refusals, decision };
      this.RefusedRetries.set(key, entry);
      this.later(delay + REFUSED_COPY_HOLD_MAX_MS, () => {
        if (this.RefusedRetries.get(key) === entry) this.RefusedRetries.delete(key);
      });
    }
    return delay;
  }

  protected forgetRefusedRetry(descriptor: ISubscriptionDescriptor, msg: ConsumeMessage) {
    const key = this.pendingDeadLetterKey(descriptor.queue ?? descriptor.channel, msg);
    if (key !== undefined) this.RefusedRetries.delete(key);
  }

  /** A held delivery must not keep alive a process that exits without dispose(); dispose() clears these timers. */
  protected later(delay: number, run: () => void) {
    const timer = setTimeout(() => {
      this.RequeueTimers.delete(timer);
      run();
    }, delay);
    timer.unref?.();
    this.RequeueTimers.add(timer);
  }

  /** Per queue: a topic hands the same message id to every subscription's queue. */
  protected pendingDeadLetterKey(queue: string, msg: ConsumeMessage): string | undefined {
    const id = this.deliveryIdOf(msg);
    return id === undefined ? undefined : `${queue}\u0000${id}`;
  }

  protected deliveryIdOf(msg: ConsumeMessage): string | undefined {
    const id: unknown = msg.properties.messageId ?? msg.properties.headers?.[QueueHeaders.MessageId];
    return typeof id === 'string' && id !== '' ? id : undefined;
  }

  /**
   * Acks, or nacks without requeue, on the channel the message was delivered on. When that channel
   * is closed by now the broker has already requeued the message, so the failure is only logged.
   */
  protected settleMessage(channel: Channel, msg: ConsumeMessage, ack: boolean) {
    try {
      if (ack) {
        channel.ack(msg);
      } else {
        channel.nack(msg, false, false);
      }
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.name }, 'Cannot settle message on a closed AMQP channel for ${connection}, the broker redelivers it');
    }
  }

  /**
   * Publisher-side resilience pipeline: bounds each publish by a timeout and retries transient
   * failures / nacks with exponential backoff. Consumer dedup ( by JobId ) makes the resulting
   * rare duplicates harmless.
   */
  protected buildEmitPipeline(): ResiliencePipeline<void> {
    const { receiptTimeout, retryDelay } = this.Options;

    return new ResiliencePipelineBuilder<void>()
      .addRetry({ MaxRetryAttempts: this.Options.options.emitRetries, Delay: retryDelay > 0 ? retryDelay : 200, MaxDelay: 30000, BackoffType: BackoffType.Exponential, UseJitter: true })
      .addTimeout(receiptTimeout)
      .build();
  }

  protected async publishMessage(message: IQueueMessage): Promise<void> {
    const channels = this.getChannelForMessage(message);
    const buffer = Buffer.from(JSON.stringify(message));

    const publishOptions: Options.Publish = {
      persistent: !!message.Persistent,
      contentType: 'application/json',
    };

    if ((message as IQueueJob).JobId) {
      publishOptions.correlationId = (message as IQueueJob).JobId;
    }

    if (message.MessageId) {
      publishOptions.messageId = message.MessageId;
    }

    if (message.Headers || message.MessageId) {
      publishOptions.headers = { ...withoutTransportHeaders(message.Headers), ...(message.MessageId ? { [QueueHeaders.MessageId]: message.MessageId } : {}) };
    }

    if (message.Priority) {
      publishOptions.priority = message.Priority;
    }

    for (const c of channels) {
      await this.EmitPipeline.execute(() => this.publishToChannel(c, buffer, publishOptions));
      this.Log.trace({ messageType: message.Type, messageName: message.Name, channel: c, connection: this.Options.name }, 'Published ${messageType} Name: ${messageName} to channel ${channel} ( ${connection} )');
    }
  }

  /** Asserts the destination ( once ) and publishes a single message on the confirm channel. */
  protected async publishToChannel(channel: string, buffer: Buffer, options: Options.Publish): Promise<void> {
    if (this.isTopic(channel)) {
      await this.assertExchange(this.PublishChannel, channel);
      await this.publishWithConfirm(channel, '', buffer, options);
    } else {
      await this.assertQueue(this.PublishChannel, channel);
      await this.publishWithConfirm('', channel, buffer, options);
    }
  }

  /**
   * Publishes on the confirm channel and resolves only once the broker acks the message.
   */
  protected publishWithConfirm(exchange: string, routingKey: string, content: Buffer, options: Options.Publish): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.PublishChannel.publish(exchange, routingKey, content, options, (err) => {
        if (err) {
          reject(err instanceof Error ? err : new UnexpectedServerError(`Broker nacked message on ${exchange || routingKey}`, err));
        } else {
          resolve();
        }
      });
    });
  }

  protected async flushPendingEmits() {
    if (this.PendingEmits.length === 0) {
      return;
    }

    const pending = this.PendingEmits;
    this.PendingEmits = [];

    this.Log.info({ count: pending.length, connection: this.Options.name }, 'Flushing ${count} buffered message(s) for queue ${connection}');

    for (const p of pending) {
      this.publishMessage(p.message).then(p.resolve).catch(p.reject);
    }
  }

  /**
   * Declares ( and for topics binds ) the broker queue a subscription should consume from.
   */
  protected async assertSubscriptionQueue(channel: string, subscriptionId?: string, durable?: boolean): Promise<string> {
    if (!this.isTopic(channel)) {
      return this.assertQueue(this.ConsumeChannel, channel);
    }

    await this.assertExchange(this.ConsumeChannel, channel);

    let queueName: string;

    if (durable) {
      if (!subscriptionId) {
        throw new InvalidArgument(`subscriptionId cannot be empty if using durable subscriptions`);
      }

      const q = await this.ConsumeChannel.assertQueue(subscriptionId, { durable: true, exclusive: false, autoDelete: false });
      queueName = q.queue;
    } else {
      // server-named, exclusive, auto-deleted queue ( unique per subscriber )
      const q = await this.ConsumeChannel.assertQueue(subscriptionId ?? '', { durable: false, exclusive: !subscriptionId, autoDelete: true });
      queueName = q.queue;
    }

    await this.ConsumeChannel.bindQueue(queueName, channel, '');

    return queueName;
  }

  /**
   * Declares a durable work queue, asserting it on the broker only once per connection.
   */
  protected async assertQueue(channel: Channel | ConfirmChannel, name: string): Promise<string> {
    if (!this.AssertedQueues.has(name)) {
      await channel.assertQueue(name, { durable: true });
      this.AssertedQueues.add(name);
    }

    return name;
  }

  /**
   * Declares a durable fanout exchange, asserting it on the broker only once per connection.
   */
  protected async assertExchange(channel: Channel | ConfirmChannel, name: string): Promise<void> {
    if (!this.AssertedExchanges.has(name)) {
      await channel.assertExchange(name, 'fanout', { durable: true });
      this.AssertedExchanges.add(name);
    }
  }

  /**
   * A TTL queue that dead-letters expired messages back to `workQueue` through the default exchange. One per work queue and delay.
   * `durable` is the work queue's: the retry queue of a non-durable one expires.
   */
  protected async assertRetryQueue(workQueue: string, delay: number, durable: boolean): Promise<string> {
    // RabbitMQ refuses to declare amq.* names, which a server-named work queue has
    const name = `${workQueue.startsWith('amq.') ? `spinajs.${workQueue}` : workQueue}.retry.${delay}`;

    // an expiring queue is declared before every publish: a redeclare renews its x-expires lease, a publish does not
    if (!durable || !this.AssertedRetryQueues.has(name)) {
      await this.ConsumeChannel.assertQueue(name, {
        // RabbitMQ 4.3+ refuses transient non-exclusive queues by default; x-expires still removes an unused one
        durable: true,
        arguments: {
          'x-message-ttl': delay,
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': workQueue,
          ...(durable ? {} : { 'x-expires': Math.max(2 * delay, RETRY_QUEUE_MIN_EXPIRY_MS) }),
        },
      });
      if (durable) this.AssertedRetryQueues.add(name);
    }

    return name;
  }

  /** Every subscription has a queue of its own to retry into. */
  public get RedeliversFailedEvents(): boolean {
    return true;
  }

  protected isTopic(channel: string): boolean {
    return channel.startsWith(this.TopicPrefix);
  }

  protected async closeChannel(channel?: Channel | ConfirmChannel) {
    try {
      if (channel) {
        await channel.close();
      }
    } catch (err) {
      this.Log.warn({ error: err, connection: this.Options.name }, 'Error while closing AMQP channel for ${connection}');
    }
  }

  protected disposedError() {
    return new UnexpectedServerError(`Queue connection ${this.Options.name} disposed before message could be sent`);
  }

  protected warnOnUnsupportedScheduling(message: IQueueMessage) {
    if (message.ScheduleDelay || message.ScheduleCron || message.SchedulePeriod || message.ScheduleRepeat) {
      this.Log.warn(
        { messageName: message.Name },
        'Message ${messageName} has scheduling options set, but the AMQP transport does not support delayed/scheduled delivery yet. Message will be delivered immediately.',
      );
    }
  }
}
