import { InvalidArgument, UnexpectedServerError, describeError } from '@spinajs/exceptions';
import { Config, OptionsSchema } from '@spinajs/configuration';
import { Container, IContainer, LazyInject } from '@spinajs/di';
import { ConnectionLoop, IQueueConnectionOptions, IQueueCredentialsProvider, QueueClient } from '@spinajs/queue';
import { BackoffType, CanceledException, PredicateBuilder, ResiliencePipeline, ResiliencePipelineBuilder, loggableEndpoint, loggableReason, redactSecrets, settleWithin } from '@spinajs/util';
import Stomp from '@stomp/stompjs';

import { CONNECTION_OPTIONS_SCHEMA, type IStompConnectionOptions, type IStompTransportOptions } from './options.js';
import { describeWebSocketError, guardSocket, socketFailure, STOMP_WEBSOCKET, unopenableHost } from './websocket.js';

// A connect attempt whose socket closed with no error before CONNECTED: the one boot failure stompjs dialled again after.
class ClosedBeforeConnect extends UnexpectedServerError {}

// A connection dropped before it had lived reconnectDelay: it counts as a failed attempt, so the loop waits before it dials.
class ShortLived extends UnexpectedServerError {}

// stompjs prints every frame it sends, the CONNECT frame with its passcode header too. Not `.*$`: `.` stops at a CR,
// U+2028 or U+2029, which an unescaped CONNECT header can carry.
const PASSCODE_HEADER = /^passcode:[^\n]*/gm;

interface IAttempt {
  resolve: () => void;
  reject: (err: Error) => void;
  // set right before activate(): only from then on does stompjs leaving ACTIVE mean someone else deactivated it
  activated: boolean;
}

/**
 * The stompjs client of one queue connection: boot, connect timeout, credentials, errors, readiness and dispose.
 * `StompQueueClient` adds the messaging on top.
 */
@OptionsSchema(CONNECTION_OPTIONS_SCHEMA)
export abstract class StompConnection extends QueueClient {
  declare public Options: IStompConnectionOptions;

  @LazyInject(Container)
  protected Container: IContainer;

  @Config('process.env.QUEUE_INSTANCE_ID')
  protected InstanceId: string | undefined;

  protected Client: Stomp.Client;

  // its signal ends the boot, an attempt, the wait between two attempts and a waiting emit
  protected Loop = new ConnectionLoop(this.Options.name);

  // settles the connect in flight: the boot, or one reconnect attempt
  protected Attempt: IAttempt | undefined;

  // a failure before the first connect rejects resolve(); after it, the connection reconnects
  private Booted = false;

  private ConnectedAt = 0;

  // undefined when reconnectDelay is 0: stompjs's way to turn reconnect off
  private ReconnectPipeline: ResiliencePipeline<void> | undefined;

  private ReconnectDelay = 0;

  // settles when every deactivate() of the current client has: stompjs throws from activate() while it is still DEACTIVATING
  private Stopping: Promise<void> = Promise.resolve();

  // closes a socket whose connect has not finished in connectionTimeout; unref'd, so it never keeps a process alive
  protected ConnectWatcher: ReturnType<typeof setTimeout> | undefined;

  private disposal: Promise<void> | undefined;

  // the promise the last resolve() returned; unless its boot failed, a second resolve() returns it
  protected Resolving: Promise<void> | undefined;

  protected get TransportOptions(): IStompTransportOptions {
    return this.Options.options;
  }

  protected get ReceiptTimeout(): number {
    return this.Options.receiptTimeout ?? this.TransportOptions.receiptTimeout;
  }

  protected buildClientId(): string {
    const base = super.buildClientId();
    // ActiveMQ refuses a second connection with the same client-id, so replicas need a stable per-instance suffix
    const suffix = this.TransportOptions.clientIdSuffix || this.InstanceId;
    return suffix ? `${base}-${suffix}` : base;
  }

  /**
   * `true` when there is an active connection with the broker.
   */
  public get Connected(): boolean {
    return this.Client?.connected ?? false;
  }

  /**
   * Resolves once the client is connected, at once when it is, optionally bounded by `timeoutMs`.
   * Rejects when nothing reconnects it, and once `dispose()` closes the connection.
   */
  public whenReady(timeoutMs?: number): Promise<void> {
    return this.Loop.whenReady(timeoutMs);
  }

  /** @param options - an entry `checkOptions()` accepted for the class: the client has no defaults of its own */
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
    const { host } = this.Options;

    try {
      return this.Container.resolve(STOMP_WEBSOCKET, [host]);
    } catch (err) {
      // `ws` quotes an address it cannot parse
      throw new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${loggableEndpoint(host)}: ${this.reason(err)}`);
    }
  }

  public async resolve() {
    // a disposed connection stays disposed: the container builds a new instance for the name
    if (this.Disposing) {
      throw new UnexpectedServerError(`Queue connection ${this.Options.name} is disposed`);
    }

    // a second client would be orphaned: dispose() reaches only the latest. Every failed first connect deactivates
    // its client, so a retry after a failed boot builds a new one.
    if (this.Resolving !== undefined) {
      return this.Resolving;
    }

    // refused before a stompjs client exists: nothing is dialled
    const { host } = this.Options;
    const appFactory = this.TransportOptions.webSocketFactory;
    const unopenable = typeof appFactory === 'function' ? undefined : unopenableHost(host);
    if (unopenable) {
      throw new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${loggableEndpoint(host)}: ${unopenable}`);
    }

    const broker = loggableEndpoint(host);
    this.Log.info({ host: broker, clientId: this.ClientId }, 'Connecting to STOMP queue at ${host} with client-id: ${clientId} ...');

    const socketFailed = (err: unknown): void => {
      const reason = this.reason(err);
      if (!this.Booted) {
        attempt()?.reject(new InvalidArgument(`Queue connection ${this.Options.name} cannot open a websocket to ${broker}: ${reason}`));
        return;
      }

      // disposed while the factory ran: no attempt follows
      if (!this.Client.active) return;
      this.Log.error({ broker, reason, clientId: this.ClientId }, 'Cannot open a websocket to ${broker}: ${reason}, client-id: ${clientId} ( will auto-reconnect if active )');
    };
    let watchFor = 0;

    this.Client = this.createClient({
      brokerURL: host,
      connectHeaders: {
        // stompjs prints an unset header as the text undefined
        ...(this.Options.login ? { login: this.Options.login } : {}),
        ...(this.Options.password ? { passcode: this.Options.password } : {}),
        'client-id': this.ClientId,
      },
      reconnectDelay: this.Options.reconnectDelay,
      heartbeatIncoming: this.Options.heartbeatIncoming,
      heartbeatOutgoing: this.Options.heartbeatOutgoing,
      connectionTimeout: this.Options.connectionTimeout,

      // additional options ( may override any of the values above )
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
    const client = this.Client;
    // a client whose boot failed reports its socket close after the next resolve() built a new one: it must not settle that one's attempt
    const attempt = (): IAttempt | undefined => (this.Client === client ? this.Attempt : undefined);
    // stompjs needs the wait for a closing socket per client: a new client does not wait for an old one's socket
    this.Stopping = Promise.resolve();

    // stompjs's own watcher is a ref'd timer that its deactivate() does not clear, so it kept a process alive for up to
    // connectionTimeout after dispose(). Read from the built client: an options.connectionTimeout or a createClient()
    // override counts, and createClient() still received the configured value.
    watchFor = this.Client.connectionTimeout;
    this.Client.connectionTimeout = 0;

    // stompjs reconnects at a fixed delay; the retry pipeline backs off instead
    const backoff = (retries: (err: unknown) => boolean): ResiliencePipeline<void> | undefined =>
      this.buildReconnectPipeline(this.Client.reconnectDelay, Math.max(this.TransportOptions.maxReconnectDelay, this.Client.reconnectDelay), broker, retries);
    this.ReconnectDelay = this.Client.reconnectDelay;
    this.ReconnectPipeline = backoff((err) => !this.Disposing && !(err instanceof CanceledException));
    // at boot only a socket that closed with no error is dialled again, as stompjs did; every other failure rejects resolve()
    const bootPipeline = backoff((err) => err instanceof ClosedBeforeConnect);
    this.Client.reconnectDelay = 0;

    // stompjs is chatty; keep it at trace unless the connection asks for debug output
    const debugLevel = this.Options.debug ? 'debug' : 'trace';
    this.Client.debug = (str: string) => {
      this.Log[debugLevel](`${this.reason(str.replace(PASSCODE_HEADER, 'passcode:***'))}, Client-id: ${this.ClientId}, name: ${this.Options.name}`);
    };

    // lifecycle handlers, installed once per client: they log, settle the attempt in flight and start the reconnect loop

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
        { code: evt?.code ?? 'unknown', reason: evt?.reason && this.reason(evt.reason), clientId: this.ClientId },
        'STOMP websocket closed ( code: ${code}${?reason}, reason: ${reason}${/reason} ), client-id: ${clientId} ( will auto-reconnect if active )',
      );
      if (this.Client !== client) return;
      // the previous attempt's socket can close late, while the next attempt still waits for it: that one has not failed
      const current = attempt();
      if (current?.activated) current.reject(new ClosedBeforeConnect(`Cannot connect to queue server at ${broker}: the websocket closed ( code: ${evt?.code ?? 'unknown'} )`));
      if (this.Loop.IsUp) this.reconnect();
    };

    // an options.onChangeState lands here through the spread, as options.beforeConnect does
    const appStateHook: ((state: Stomp.ActivationState) => void) | null | undefined = this.Client.onChangeState;
    this.Client.onChangeState = (state) => {
      // Only an extender's deactivate() takes stompjs out of ACTIVE during an attempt. Rejected at DEACTIVATING, before
      // stompjs closes the socket: the error that close reports would count as a failed attempt and the loop would go on.
      const current = attempt();
      if (state !== Stomp.ActivationState.ACTIVE && current?.activated) {
        current.reject(new CanceledException(`Queue connection ${this.Options.name} was deactivated`));
      }
      if (typeof appStateHook === 'function') appStateHook.call(client, state);
    };

    // if a credential provider is configured, refresh credentials right before
    // every ( re )connect - supports rotating secrets / token based auth
    if (this.Options.credentialProvider) {
      this.Client.beforeConnect = async () => {
        try {
          const provider = await this.Container.resolve<IQueueCredentialsProvider>(this.Options.credentialProvider!);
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
          const reason = this.reason(err);
          if (!this.Booted) {
            attempt()?.reject(new UnexpectedServerError(`Cannot get credentials for queue connection ${this.Options.name} from provider ${this.Options.credentialProvider}`, new Error(reason)));
            return;
          }

          // reconnect with the last credentials: a broker refusal closes the socket and the transport retries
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
          const reason = this.reason(err);
          if (!this.Booted) {
            attempt()?.reject(new InvalidArgument(`Queue connection ${this.Options.name}: options.beforeConnect failed: ${reason}`));
            return;
          }

          // disposed while the hook ran: stompjs does not connect
          if (!this.Client.active) return;
          this.Log.error({ reason, clientId: this.ClientId }, 'options.beforeConnect failed: ${reason}, client-id: ${clientId} ( connecting anyway )');
        }
      };
    }

    // onConnect fires on EVERY ( re )connect: onConnected() replays subscriptions there
    this.Client.onConnect = () => {
      clearTimeout(this.ConnectWatcher);
      this.ConnectWatcher = undefined;
      this.ConnectedAt = Date.now();
      this.Log.success({ clientId: this.ClientId }, 'Connected to STOMP client, client-id: ${clientId}');
      this.onConnected();
      this.Loop.up();
      attempt()?.resolve();
    };

    this.Client.onStompError = (frame) => {
      // Compliant brokers terminate the connection after an ERROR frame.
      // Bad login / passcode typically surfaces here.
      // a broker can echo the CONNECT frame's login and passcode headers
      const brokerMessage = this.reason(frame.headers['message'] ?? '');
      const details = this.reason(frame.body);
      this.Log.error({ brokerMessage }, 'Broker reported error: ${brokerMessage}');
      this.Log.error({ details }, 'Additional details: ${details}');

      const hint = /already connected|InvalidClientID/i.test(brokerMessage) ? ` - client-id ${this.ClientId} is in use by another connection; give every replica a stable, unique QUEUE_INSTANCE_ID ( or options.clientIdSuffix )` : '';
      attempt()?.reject(new UnexpectedServerError(`Cannot connect to queue server at ${broker}: ${brokerMessage}${hint}`, Object.assign(new Error(brokerMessage), { body: details })));
    };

    this.Client.onWebSocketError = (err) => {
      // Settle FIRST. This handler runs inside the socket's event dispatch - anything
      // thrown here ( a bad log call, a serializer choking on the event ) becomes an
      // uncaughtException and, worse, would leave the initial-connect promise pending
      // forever, hanging whoever awaits resolve() ( QueueService boot ).
      const reason = this.reason(describeWebSocketError(err));

      attempt()?.reject(new UnexpectedServerError(`Cannot connect to queue server at ${broker}, websocket error: ${reason}`, socketFailure(err, reason)));

      // dispose() closed a socket that was still connecting: that is not a failure
      if (this.Disposing) return;

      try {
        this.Log.error({ reason, clientId: this.ClientId }, 'Websocket error: ${reason}, client-id: ${clientId}');
      } catch {
        // logging must never take the connection down
      }
    };

    // reconnectDelay 0 has no pipeline: one attempt, and a close with no error rejects too ( v4 stayed pending for ever )
    const boot = bootPipeline ? bootPipeline.execute((ctx) => this.connectOnce(ctx.Signal), { Signal: this.Loop.Signal }) : this.connectOnce(this.Loop.Signal);
    const booting = async (): Promise<void> => {
      // the container learns of the client only when the boot ends, so its dispose() cannot reach it before
      const stop = (): void => void this.dispose();
      this.Container.once('di.dispose', stop);
      try {
        await boot;
      } catch (err) {
        // a failed boot leaves no client behind, so the next resolve() builds a new one
        this.Resolving = undefined;
        if (this.Disposing) throw new UnexpectedServerError(`Queue connection ${this.Options.name} was disposed before it connected`);
        if (err instanceof CanceledException) throw new UnexpectedServerError(`Queue connection ${this.Options.name} was deactivated before it connected`);
        throw err;
      } finally {
        this.Container.off('di.dispose', stop);
      }
      this.Booted = true;
    };
    this.Resolving = booting();
    return this.Resolving;
  }

  /** The queue service and the container both dispose a client: a second call returns the promise of the first. */
  public dispose(): Promise<void> {
    if (!this.disposal) {
      this.Log.info({ connection: this.Options.name }, 'Disposing queue connection ${connection} ...');
      this.disposal = this.closeConnection();
    }
    return this.disposal;
  }

  protected async closeConnection(): Promise<void> {
    this.Disposing = true;
    this.onDisposing();
    // read before the deactivate: stompjs lets go of it there, and its forceDisconnect() then does nothing
    const socket = this.Client?.webSocket;

    // resolve() maps it to "disposed before it connected"
    this.Loop.end(new UnexpectedServerError(`Queue connection ${this.Options.name} is disposed`));
    clearTimeout(this.ConnectWatcher);
    this.ConnectWatcher = undefined;

    if (!this.Client) {
      return;
    }

    // stompjs waits without a limit for the receipt of its DISCONNECT and for the socket to close
    const { status } = await settleWithin(this.deactivateClient(), this.ReceiptTimeout);
    if (status === 'timeout') {
      this.Log.warn({ connection: this.Options.name, receiptTimeout: this.ReceiptTimeout }, 'The broker of ${connection} did not confirm the disconnect in ${receiptTimeout} ms, closing the socket');
      if (socket?.terminate) socket.terminate();
      else socket?.close();
    }

    this.Log.success('STOMP client deactivated');
  }

  /** One connect: resolves on the CONNECTED frame, rejects on its first failure or when `signal` aborts. */
  protected connectOnce(signal: AbortSignal): Promise<void> {
    // dispose() aborts with its own error; any other reason is a plain cancel, as in @spinajs/util
    const aborted = (): Error => (signal.reason instanceof Error ? signal.reason : new CanceledException(`Queue connection ${this.Options.name} connect was canceled`));

    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(aborted());
        return;
      }

      const finish = (): boolean => {
        if (this.Attempt !== attempt) return false;
        this.Attempt = undefined;
        signal.removeEventListener('abort', onAbort);
        clearTimeout(this.ConnectWatcher);
        this.ConnectWatcher = undefined;
        return true;
      };
      const attempt: IAttempt = {
        activated: false,
        resolve: () => {
          if (finish()) resolve();
        },
        reject: (err) => {
          if (!finish()) return;
          void this.deactivateClient();
          reject(err);
        },
      };
      const onAbort = (): void => attempt.reject(aborted());

      this.Attempt = attempt;
      signal.addEventListener('abort', onAbort, { once: true });

      const start = async (): Promise<void> => {
        // a closed socket leaves stompjs ACTIVE with nothing scheduled, and activate() ignores an active client
        await (this.Client.active ? this.deactivateClient() : this.Stopping);
        if (this.Attempt !== attempt) return;
        attempt.activated = true;
        this.Client.activate();
      };
      start().catch((err: unknown) => attempt.reject(err instanceof Error ? err : new UnexpectedServerError(`Queue connection ${this.Options.name} cannot activate the stompjs client`)));
    });
  }

  protected deactivateClient(): Promise<void> {
    // Called in this turn, not chained: socketFailed and the beforeConnect wrappers read Client.active right after a dispose().
    // Only the wait for the socket to close is chained.
    const stopped = this.Client.deactivate().catch(() => undefined);
    this.Stopping = Promise.all([this.Stopping, stopped]).then(() => undefined);
    return this.Stopping;
  }

  protected reconnect(): void {
    const pipeline = this.ReconnectPipeline;
    // an extender's deactivate() closed the socket: nothing dials before its activate()
    if (!pipeline || !this.Client.active) {
      if (!pipeline) this.Log.warn({ connection: this.Options.name }, 'Reconnect is off ( reconnectDelay 0 ), queue connection ${connection} stays down');
      this.Loop.lost();
      return;
    }

    const lived = Date.now() - this.ConnectedAt;
    let shortLived = lived < this.ReconnectDelay;
    this.Loop.lost((signal) =>
      pipeline.execute(
        (ctx) => {
          if (!shortLived) return this.connectOnce(ctx.Signal);
          shortLived = false;
          return Promise.reject(new ShortLived(`Queue connection ${this.Options.name} was dropped ${lived}ms after it connected`));
        },
        { Signal: signal },
      ),
    );
  }

  /**
   * The text of an error for a log line or another error. It masks the broker address and the credentials of this moment:
   * a provider replaces them before every connect.
   */
  private reason(err: unknown): string {
    const { host, password, login } = this.Options;
    const headers = this.Client?.connectHeaders;
    return redactSecrets(loggableReason(describeError(err), host), [password, login, headers?.login, headers?.passcode]);
  }

  /** `retries` says which failed attempts are followed by another one; every other failure ends the pipeline. */
  private buildReconnectPipeline(baseDelay: number, maxDelay: number, broker: string, retries: (err: unknown) => boolean): ResiliencePipeline<void> | undefined {
    if (!(baseDelay > 0)) return undefined;

    return new ResiliencePipelineBuilder<void>()
      .addRetry({
        MaxRetryAttempts: Number.POSITIVE_INFINITY,
        Delay: baseDelay,
        BackoffType: BackoffType.Exponential,
        UseJitter: true,
        MaxDelay: maxDelay,
        ShouldHandle: new PredicateBuilder<void>().handleError(retries),
        OnRetry: ({ AttemptNumber, Outcome, RetryDelay }) => {
          try {
            this.Log.warn(
              { attempt: AttemptNumber, broker, reason: this.reason(Outcome.Error), delay: RetryDelay.totalMilliseconds, clientId: this.ClientId },
              'Reconnect attempt ${attempt} to ${broker} failed: ${reason}, next attempt in ${delay}ms, client-id: ${clientId}',
            );
          } catch {
            // the retry strategy awaits this hook unguarded: a throw here would end the loop for good
          }
        },
      })
      .build();
  }

  /** Runs on every ( re )connect, before `whenReady()` callers are released. */
  protected abstract onConnected(): void;

  /** Runs in `dispose()` once `Disposing` is set, before `whenReady()` callers are rejected and the client is deactivated. */
  protected abstract onDisposing(): void;
}
