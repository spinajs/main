import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';
import { DI } from '@spinajs/di';
import { IQueueConnectionOptions, IQueueCredentialsProvider, QueueClient } from '@spinajs/queue';
import { loggableEndpoint } from '@spinajs/util';
import Stomp from '@stomp/stompjs';

import { reasonOf, withoutPasscode } from './redaction.js';
import { createStompWebSocket, describeWebSocketError, guardSocket, socketFailure, STOMP_WEBSOCKET, unopenableHost } from './websocket.js';

/**
 * Time to wait for the initial STOMP connection before giving up.
 * Can be overridden via `Options.connectionTimeout`.
 */
const DEFAULT_CONNECTION_TIMEOUT_MS = 10000;

/**
 * Default reconnect / heartbeat timings used when not provided in connection options.
 *
 * NOTE on heartbeats: the default ( 4s ) suits brokers that support STOMP heartbeats over
 * WebSocket ( eg. ActiveMQ ). RabbitMQ Web-STOMP / SockJS does NOT support heartbeats - when
 * targeting it, set `heartbeatIncoming` and `heartbeatOutgoing` to 0 in the connection options,
 * otherwise the connection will be dropped. We keep 4s as the default so dead-connection
 * detection still works on brokers that do support it.
 */
const DEFAULT_RECONNECT_DELAY_MS = 5000;
const DEFAULT_HEARTBEAT_MS = 4000;

/** The transport keys of the untyped `IQueueConnectionOptions.options` bag. */
export interface IStompTransportOptions {
  clientIdSuffix?: string;
  receiptTimeout?: number;
  emitReconnectTimeout?: number;
  emitRetries?: number;
  prefetch?: unknown;
  virtualTopics?: unknown;
  webSocketFactory?: (() => Stomp.IStompSocket) | null;
}

interface IReadyWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface IFirstConnect {
  resolve: () => void;
  reject: (err: Error) => void;
}

/**
 * The stompjs client of one queue connection: boot, connect timeout, credentials, errors, readiness and dispose.
 * `StompQueueClient` adds the messaging on top.
 */
export abstract class StompConnection extends QueueClient {
  protected Client: Stomp.Client;

  // settlers waiting for the connection to come up ( see whenReady ), rejected on dispose
  protected ReadyWaiters: IReadyWaiter[] = [];

  // settles the promise resolve() returns until the first connect settles it; dispose() rejects it
  protected FirstConnect: IFirstConnect | undefined;

  // closes a socket whose connect has not finished in connectionTimeout; unref'd, so it never keeps a process alive
  protected ConnectWatcher: ReturnType<typeof setTimeout> | undefined;

  protected Disposing = false;

  // the promise the last resolve() returned; while its client is active, a second resolve() returns it
  protected Resolving: Promise<void> | undefined;

  protected get TransportOptions(): IStompTransportOptions | undefined {
    return this.Options.options as IStompTransportOptions | undefined;
  }

  public get ClientId() {
    const base = this.Options.clientId ?? this.Options.name;
    // ActiveMQ refuses a second connection with the same client-id, so replicas need a stable per-instance suffix
    const suffix = this.TransportOptions?.clientIdSuffix || process.env.QUEUE_INSTANCE_ID;
    return suffix ? `${base}-${suffix}` : base;
  }

  /**
   * `true` when there is an active connection with the broker.
   */
  public get Connected(): boolean {
    return this.Client?.connected ?? false;
  }

  /**
   * Resolves once the client is connected. If already connected resolves immediately,
   * otherwise waits for the next ( re )connect, optionally bounded by `timeoutMs`.
   */
  public whenReady(timeoutMs?: number): Promise<void> {
    if (this.Connected) {
      return Promise.resolve();
    }

    if (this.Disposing) {
      return Promise.reject(new UnexpectedServerError(`Queue connection ${this.Options.name} is disposing`));
    }

    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const waiter: IReadyWaiter = {
        resolve: () => {
          if (timer) {
            clearTimeout(timer);
          }
          resolve();
        },
        reject: (err) => {
          if (timer) {
            clearTimeout(timer);
          }
          reject(err);
        },
      };

      if (timeoutMs) {
        timer = setTimeout(() => {
          this.ReadyWaiters = this.ReadyWaiters.filter((w) => w !== waiter);
          reject(new UnexpectedServerError(`Timeout waiting for queue connection ${this.Options.name} to become ready`));
        }, timeoutMs);
      }

      this.ReadyWaiters.push(waiter);
    });
  }

  constructor(options: IQueueConnectionOptions) {
    super(options);
  }

  /**
   * Creates the underlying stompjs client. Extracted so it can be overridden
   * ( e.g. with a fake ) in unit tests without a live broker.
   */
  protected createClient(config: Stomp.StompConfig): Stomp.Client {
    return new Stomp.Client(config);
  }

  /** Opens the raw websocket of one connect attempt through the factory registered under `STOMP_WEBSOCKET`. */
  protected createWebSocket(): Stomp.IStompSocket {
    const host = this.Options.host;
    if (!host) {
      throw new InvalidArgument(`Queue connection ${this.Options.name} has no host configured`);
    }

    try {
      // nothing registered under the token ( the registry was cleared after this module loaded ): the default, as before the token existed
      if (!DI.check(STOMP_WEBSOCKET)) return createStompWebSocket(DI.RootContainer, host);
      return DI.resolve(STOMP_WEBSOCKET, [host]);
    } catch (err) {
      // `ws` quotes an address it cannot parse
      throw new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${loggableEndpoint(host)}: ${reasonOf(err, host, [this.Options.password, this.Options.login, this.Client?.connectHeaders?.login, this.Client?.connectHeaders?.passcode])}`);
    }
  }

  public async resolve() {
    // a disposed connection stays disposed: DI builds a new instance, it never resolves a disposed one again
    if (this.Disposing) {
      throw new UnexpectedServerError(`Queue connection ${this.Options.name} is disposed`);
    }

    // a second client would be orphaned: dispose() reaches only the latest. Every failed first connect deactivates
    // its client, so a retry after a failed boot builds a new one.
    if (this.Resolving !== undefined && this.Client?.active) {
      return this.Resolving;
    }

    // refused before a stompjs client exists: nothing is dialled
    const host = this.Options.host;
    if (!host) {
      throw new InvalidArgument(`Queue connection ${this.Options.name} has no host configured`);
    }

    const appFactory = this.TransportOptions?.webSocketFactory;
    const unopenable = typeof appFactory === 'function' ? undefined : unopenableHost(host);
    if (unopenable) {
      throw new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${loggableEndpoint(host)}: ${unopenable}`);
    }

    this.readTransportOptions();

    const broker = loggableEndpoint(host);
    this.Log.info({ host: broker, clientId: this.ClientId }, 'Connecting to STOMP queue at ${host} with client-id: ${clientId} ...');
    // read when a reason is built: a credential provider replaces the passcode before every connect
    const secrets = (): Array<string | undefined> => [this.Options.password, this.Options.login, this.Client?.connectHeaders?.login, this.Client?.connectHeaders?.passcode];

    let socketFailed: (err: unknown) => void;
    let watchFor = 0;

    this.Client = this.createClient({
      brokerURL: host,
      connectHeaders: {
        login: this.Options.login,
        passcode: this.Options.password,
        'client-id': this.ClientId,
      },
      reconnectDelay: this.Options.reconnectDelay ?? DEFAULT_RECONNECT_DELAY_MS,
      heartbeatIncoming: this.Options.heartbeatIncoming ?? DEFAULT_HEARTBEAT_MS,
      heartbeatOutgoing: this.Options.heartbeatOutgoing ?? DEFAULT_HEARTBEAT_MS,
      connectionTimeout: this.Options.connectionTimeout ?? DEFAULT_CONNECTION_TIMEOUT_MS,

      // additional options ( may override any of the defaults above )
      ...this.Options.options,

      // `ws` instead of the `websocket` package's W3C shim: the shim swallows the
      // connect-failure reason ( ECONNREFUSED / ETIMEDOUT / 401 / TLS ) and hands stompjs an
      // event whose `target` walks into the TLSSocket, so nothing about WHY a connection
      // failed ever reached the log. `ws` surfaces the real Error in `ErrorEvent.error`.
      // After the spread, so that an application's options.webSocketFactory is wrapped too: the factory runs inside
      // stompjs's un-awaited connect loop, where a throw is an unhandled rejection with no socket close, so resolve()
      // would never settle and no reconnect would be scheduled.
      webSocketFactory: () => {
        // armed where stompjs armed its own: after beforeConnect, right before the socket is created
        clearTimeout(this.ConnectWatcher);
        if (watchFor > 0) {
          this.ConnectWatcher = setTimeout(() => {
            if (!this.Client.active || this.Client.connected) return;
            this.Client.debug(`Connection not established in ${watchFor}ms, closing socket`);
            this.Client.forceDisconnect();
          }, watchFor);
          this.ConnectWatcher.unref();
        }

        // stompjs calls an application's factory with its client as `this`
        return guardSocket(() => (typeof appFactory === 'function' ? appFactory.call(this.Client) : this.createWebSocket()), (err) => socketFailed(err));
      },
    });

    // stompjs's own watcher is a ref'd timer that its deactivate() does not clear, so it kept a process alive for up to
    // connectionTimeout after dispose(). Read from the built client: an options.connectionTimeout or a createClient()
    // override counts, and createClient() still received the configured value.
    watchFor = this.Client.connectionTimeout;
    this.Client.connectionTimeout = 0;

    // stompjs is chatty; keep it at trace unless the connection asks for debug output
    const debugLevel = this.Options.debug ? 'debug' : 'trace';
    this.Client.debug = (str: string) => {
      this.Log[debugLevel](`${reasonOf(withoutPasscode(str), host, secrets())}, Client-id: ${this.ClientId}, name: ${this.Options.name}`);
    };

    // lifecycle handlers that simply log - installed once, never reassigned

    this.Client.onUnhandledMessage = (message) => {
      this.Log.warn({ destination: message.headers?.destination ?? '<unknown>', connection: this.Options.name, body: message.body }, 'Received unhandled message on ${destination} ( ${connection} ): ${body}');
    };

    this.Client.onDisconnect = () => {
      this.Log.warn({ clientId: this.ClientId }, 'Disconnected from STOMP client, client-id: ${clientId}');
    };

    this.Client.onWebSocketClose = (evt: { code?: number; reason?: string } | undefined) => {
      // 1000 = clean close, 1006 = abnormal ( connect failed / dropped without a close frame ),
      // anything else usually comes from the broker with a reason
      this.Log.warn(
        { code: evt?.code ?? 'unknown', reason: evt?.reason && reasonOf(evt.reason, host, secrets()), clientId: this.ClientId },
        'STOMP websocket closed ( code: ${code}${?reason}, reason: ${reason}${/reason} ), client-id: ${clientId} ( will auto-reconnect if active )',
      );
    };

    this.Resolving = new Promise<void>((resolve, reject) => {
      // ensures we settle the initial-connect promise exactly once, and that a
      // broker / websocket error only rejects BEFORE the first successful connect
      let settled = false;
      const first: IFirstConnect = {
        resolve: () => {
          settled = true;
          if (this.FirstConnect === first) this.FirstConnect = undefined;
          clearTimeout(this.ConnectWatcher);
          this.ConnectWatcher = undefined;
          resolve();
        },
        reject: (err) => {
          settled = true;
          if (this.FirstConnect === first) this.FirstConnect = undefined;
          clearTimeout(this.ConnectWatcher);
          this.ConnectWatcher = undefined;
          reject(err);
        },
      };
      this.FirstConnect = first;

      socketFailed = (err) => {
        const reason = reasonOf(err, host, secrets());
        if (!settled) {
          void this.Client.deactivate();
          first.reject(new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${broker}: ${reason}`));
          return;
        }

        // disposed while the factory ran: stompjs does not reconnect
        if (!this.Client.active) return;
        this.Log.error({ broker, reason, clientId: this.ClientId }, 'Cannot open a websocket to ${broker}: ${reason}, client-id: ${clientId} ( will auto-reconnect if active )');
      };

      // if a credential provider is configured, refresh credentials right before
      // every ( re )connect - supports rotating secrets / token based auth
      if (this.Options.credentialProvider) {
        this.Client.beforeConnect = async () => {
          try {
            const provider = DI.resolve<IQueueCredentialsProvider>(this.Options.credentialProvider!);
            const creds = await provider.getCredentials(this.Options);

            this.Client.connectHeaders = {
              'client-id': this.ClientId,
              ...(creds.login ? { login: creds.login } : {}),
              ...(creds.passcode ? { passcode: creds.passcode } : {}),
            };
          } catch (err) {
            // stompjs does not await its connect loop: a throw here would be an unhandled rejection
            // with no socket close, so no reconnect would ever be scheduled. The provider's error can quote the
            // credential it failed to fetch, so only its redacted reason is kept.
            const reason = reasonOf(err, host, secrets());
            if (!settled) {
              void this.Client.deactivate();
              first.reject(new UnexpectedServerError(`Cannot get credentials for queue connection ${this.Options.name} from provider ${this.Options.credentialProvider}`, new Error(reason)));
              return;
            }

            // reconnect with the last credentials: a broker refusal closes the socket and stompjs retries
            this.Log.error({ reason, provider: this.Options.credentialProvider, clientId: this.ClientId }, 'Credential provider ${provider} failed: ${reason}, reconnecting with previous credentials, client-id: ${clientId}');
          }
        };
      } else {
        // an options.beforeConnect lands here through the spread; the config's value can be anything, stompjs calls it blindly
        const appHook: (() => void | Promise<void>) | null | undefined = this.Client.beforeConnect;
        this.Client.beforeConnect = async () => {
          try {
            if (typeof appHook === 'function') await appHook.call(this.Client);
          } catch (err) {
            // the same un-awaited connect loop as the credential provider's: a throw would hang resolve() and print raw
            const reason = reasonOf(err, host, secrets());
            if (!settled) {
              void this.Client.deactivate();
              first.reject(new InvalidArgument(`Queue connection ${this.Options.name}: options.beforeConnect failed: ${reason}`));
              return;
            }

            // disposed while the hook ran: stompjs does not connect
            if (!this.Client.active) return;
            this.Log.error({ reason, clientId: this.ClientId }, 'options.beforeConnect failed: ${reason}, client-id: ${clientId} ( connecting anyway )');
          }
        };
      }

      // onConnect fires on EVERY ( re )connect - this is where we replay
      // subscriptions and flush buffered emits so the client survives drops
      this.Client.onConnect = () => {
        clearTimeout(this.ConnectWatcher);
        this.ConnectWatcher = undefined;
        this.Log.success({ clientId: this.ClientId }, 'Connected to STOMP client, client-id: ${clientId}');

        this.onConnected();
        this.flushReadyWaiters();

        if (!settled) {
          first.resolve();
        }
      };

      this.Client.onStompError = (frame) => {
        // Compliant brokers terminate the connection after an ERROR frame.
        // Bad login / passcode typically surfaces here.
        // a broker can echo the CONNECT frame's login and passcode headers
        const brokerMessage = reasonOf(frame.headers['message'] ?? '', host, secrets());
        const details = reasonOf(frame.body, host, secrets());
        this.Log.error({ brokerMessage }, 'Broker reported error: ${brokerMessage}');
        this.Log.error({ details }, 'Additional details: ${details}');

        if (!settled) {
          const hint = /already connected|InvalidClientID/i.test(brokerMessage) ? ` - client-id ${this.ClientId} is in use by another connection; give every replica a stable, unique QUEUE_INSTANCE_ID ( or options.clientIdSuffix )` : '';
          this.Client.deactivate();
          first.reject(new UnexpectedServerError(`Cannot connect to queue server at ${broker}: ${brokerMessage}${hint}`, Object.assign(new Error(brokerMessage), { body: details })));
        }
      };

      this.Client.onWebSocketError = (err) => {
        // Settle FIRST. This handler runs inside the socket's event dispatch - anything
        // thrown here ( a bad log call, a serializer choking on the event ) becomes an
        // uncaughtException and, worse, would leave the initial-connect promise pending
        // forever, hanging whoever awaits resolve() ( QueueService boot ).
        const reason = reasonOf(describeWebSocketError(err), host, secrets());

        if (!settled) {
          void this.Client.deactivate();
          first.reject(new UnexpectedServerError(`Cannot connect to queue server at ${broker}, websocket error: ${reason}`, socketFailure(err, reason)));
        }

        // dispose() closed a socket that was still connecting: that is not a failure
        if (this.Disposing) return;

        try {
          this.Log.error({ reason, clientId: this.ClientId }, 'Websocket error: ${reason}, client-id: ${clientId}');
        } catch {
          // logging must never take the connection down
        }
      };

      this.Client.activate();
    });
    return this.Resolving;
  }

  public async dispose() {
    this.Log.info({ connection: this.Options.name }, 'Disposing queue connection ${connection} ...');

    this.Disposing = true;
    this.onDisposing();

    const waiters = this.ReadyWaiters;
    this.ReadyWaiters = [];
    for (const w of waiters) {
      w.reject(new UnexpectedServerError(`Queue connection ${this.Options.name} disposed before it became ready`));
    }

    // stompjs does not connect once deactivated, so nothing else would settle it
    this.FirstConnect?.reject(new UnexpectedServerError(`Queue connection ${this.Options.name} was disposed before it connected`));
    clearTimeout(this.ConnectWatcher);
    this.ConnectWatcher = undefined;

    if (!this.Client) {
      return;
    }

    // deactivate() resolves once the underlying websocket is disposed
    await this.Client.deactivate();

    this.Log.success('STOMP client deactivated');
  }

  /**
   * Resolves everyone waiting on {@link whenReady}. Called from `onConnect`.
   */
  protected flushReadyWaiters() {
    if (this.ReadyWaiters.length === 0) {
      return;
    }

    const waiters = this.ReadyWaiters;
    this.ReadyWaiters = [];

    for (const w of waiters) {
      w.resolve();
    }
  }

  /** Reads the transport options the messaging layer needs; throws `InvalidArgument` before anything is dialled. */
  protected abstract readTransportOptions(): void;

  /** Runs on every ( re )connect, before `whenReady()` callers are released. */
  protected abstract onConnected(): void;

  /** Runs in `dispose()` once `Disposing` is set, before waiters are rejected and the client is deactivated. */
  protected abstract onDisposing(): void;
}
