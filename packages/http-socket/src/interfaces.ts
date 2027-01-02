import type { IncomingHttpHeaders, Server as HttpNodeServer } from 'http';
import type { Server as HttpsNodeServer } from 'https';
import { principalKey } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { AsyncService } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import type { IPolicyGroup, IResolvedRoutePolicies } from '@spinajs/http';
import type { Decision, IAuthnPrincipalStorage, IAuthzAsyncStorage } from '@spinajs/authz';
import type { SocketConnection } from './connection.js';
import type { BaseSocketController } from './controller.js';
import { SocketException } from '@spinajs/http-socket-common';
import type { CommandRequest, ContractShape, SocketContract, SocketError } from '@spinajs/http-socket-common';
import { AuthenticationFailed } from '@spinajs/exceptions';
import type { TokenBucket } from './limits.js';

export interface ISocketRateConfig {
  perSecond: number;
  burst: number;
}

export interface ISocketIdempotencyConfig {
  /**
   * Class name of an IdempotencyStore of @spinajs/idempotency; this whole object is its first constructor argument. The shipped default names 'MemoryIdempotencyStore'. null: sockets claim on the
   * store of IdempotencyService (`idempotency.store`).
   */
  service?: string | null;
  /** How long a completed key replays its reply. */
  ttlMs: number;
  /** MemoryIdempotencyStore named by `service`: completed keys kept at most; the oldest go first. */
  maxEntries: number;
  /** Lease of a running claim; a claim of a replica that died is taken over once it ends. Not set: `idempotency.lease`. */
  lease?: string | number;
}

export interface ISocketCorsConfig {
  /** Exact origins allowed to open a socket besides same-origin pages; no wildcards. Empty: none ( authz-v3 A31 ). */
  origins: string[];
}

export interface ISocketStreamsConfig {
  /** largest credit window a client may grant one stream; a larger request or grant fails it with invalid_argument. Also the unsent packets on a connection above which its streams pause */
  maxCredits: number;
  /** streams open on one connection at once; they hold no command in-flight slot */
  maxPerConnection: number;
  /** a stream left without credit, or with its connection backlogged, this long fails with deadline_exceeded */
  stallTimeoutMs: number;
}

export interface ISocketAuthConfig {
  /** Refuse a handshake no SocketPrincipalSource resolves, instead of running it as UNATTENDED. */
  required: boolean;
  /** How often a live connection's principal is re-checked with its source, idle or not; 0 turns it off ( `ceiling.expiresAt` is still enforced ). */
  revalidateMs: number;
}

/** `http.socket` */
export interface ISocketServerConfig {
  path: string;
  cors: ISocketCorsConfig;
  auth: ISocketAuthConfig;
  pingInterval: number;
  pingTimeout: number;
  recovery: { maxDisconnectionMs: number };
  maxPayloadBytes: number;
  /** commands running on one connection at once */
  maxInFlightPerConnection: number;
  /** events running or waiting on one connection at once, apart from the command slots; at least rate.burst */
  maxInFlightEventsPerConnection: number;
  rate: ISocketRateConfig;
  idempotency: ISocketIdempotencyConfig;
  /** shutdown: how long running commands may finish before they are answered `unavailable` */
  drainMs: number;
  /** shutdown: the `retryAfterMs` of `sys.shutdown` and of every refusal during the drain */
  shutdownRetryAfterMs: number;
  /** `ordered` commands: how long an aborted command whose handler is still running keeps its queue place */
  ordering: { abortGraceMs: number };
  /**
   * A connect hook still running after `connectTimeoutMs` is logged, and the connection's commands and events stop
   * waiting for it. The connection then proceeds as if the hooks were done, so a disconnect hook may run while the
   * timed-out connect hook is still running.
   */
  hooks: { connectTimeoutMs: number };
  /** stream replies ( W4 ) */
  streams: ISocketStreamsConfig;
  /**
   * `default`: what happens to a command or event no enabled `@SocketAccess` / `@SocketPolicy` guards. `'deny'` refuses it
   * with AccessDenied ( `no_policy` ); `'allow'` runs it, as before 4.0, for apps still adding policies; removed in 5.0.
   */
  access: { default: 'allow' | 'deny' };
  /** socket.io adapter constructor for several instances; unset = in memory */
  adapter?: unknown;
  /**
   * engine.io transports. Prefer `['websocket']` when a principal source reads cookies: a browser
   * always sends an Origin on a WebSocket upgrade, while polling requests are plain HTTP.
   */
  transports: SocketTransport[];
}

export type SocketTransport = 'websocket' | 'polling';

/** What a `SocketPrincipalSource` sees of the socket.io handshake. */
export interface ISocketHandshake {
  /** `io(url, { auth })`: protocol, clientId, token and any app fields */
  readonly auth: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<IncomingHttpHeaders>;
  /** The handshake request's `rawHeaders`: names and values as sent, a repeated header kept apart. */
  readonly rawHeaders?: readonly string[];
  /** Unsigned raw cookie values; signed-cookie checks belong to the source. */
  readonly cookies: Readonly<Record<string, string>>;
  /**
   * The client address, from `clientAddress()` of the `RealIp` registered in the container (the one HttpServer runs,
   * so a socket and a request of one client get one address): the socket's peer, or the X-Forwarded-For entry that
   * trusted proxy hops vouch for. Plain `RealIp` trusts `http.trustProxy`; `AuthnRealIp` from `@spinajs/authn-http`
   * reads `authn.http.trustProxy`, else `http.trustProxy`. An untrusted peer's header is ignored ( SR-03 ). The stock
   * `RealIp` normalizes as HTTP does: trimmed, IPv4-mapped `::ffff:a.b.c.d` as plain IPv4; a `clientAddress()`
   * override decides its own format. The peer as it connected when `clientAddress()` returns nothing.
   */
  readonly address: string;
  /** the socket's remote address as it connected; never taken from X-Forwarded-For */
  readonly peerAddress: string;
  readonly url: string;
  readonly query: Readonly<Record<string, unknown>>;
  readonly secure: boolean;
  readonly issuedAt: number;
  /** When `AuthnCredentialSource` had the credential accepted; never client input, and unset again on a recovered connection. */
  acceptedAt?: Date;
}

/** How a `SocketPrincipalSource` judged a live connection's principal. */
export type SocketRevalidationStatus = 'valid' | 'invalid' | 'unavailable';

/**
 * `true` / `false` mean 'valid' / 'invalid' ( the pre-tri-state contract ). A 'valid' answer may carry
 * the principal as the source sees it now ( eg. a rotated token's later `ceiling.expiresAt` ); the
 * connection adopts it when it has the same `principalKey`, and is refused when it has not.
 */
export type SocketRevalidationResult = SocketRevalidationStatus | boolean | { readonly status: 'valid'; readonly principal: Principal };

/** Why the guard re-checks a live connection; a source may extend a session for an active client, as an http request does. */
export interface ISocketRevalidation {
  /**
   * 'sweep': the server-wide check every `http.socket.auth.revalidateMs`. 'command' / 'event': a client frame found that check
   * due and ran it first. 'recovery': connection state recovery restored the connection without a handshake.
   */
  readonly trigger: 'sweep' | 'recovery' | 'command' | 'event';
  /**
   * The client sent a command or an event, or reconnected, since the last 'valid' check; always true unless the trigger is 'sweep'.
   * Activity is reported at the next check, up to `revalidateMs` after it.
   */
  readonly active: boolean;
}

/**
 * Resolves the authz-v3 principal of a connection from its handshake: the socket form of
 * authz-http's `PrincipalSource`, whose `authenticate(req)` needs an express request that
 * authn-http's middleware has already seen. Sources run in ascending `order` and the first
 * non-null principal wins. Return null when the handshake carries none of your credentials;
 * throw ( eg. `Unauthenticated` ) to refuse the connection. A system or unattended principal
 * refuses the connection as a configuration error: no credential yields one ( design §14.1 ).
 */
export abstract class SocketPrincipalSource {
  public abstract readonly name: string;

  public abstract readonly order: number;

  /** `check` is set when `revalidate` asks again for a live connection; a handshake has none. A source that ignores it may take one parameter. */
  public abstract authenticate(handshake: ISocketHandshake, check?: ISocketRevalidation): Promise<Principal | null>;

  /**
   * Re-checks a live connection every `http.socket.auth.revalidateMs` ( expiry, revocation ). By
   * default the handshake must still authenticate as the same principal.
   *
   * - 'invalid' ( or `false` ): the connection is refused with `unauthenticated` and closed at once.
   *   Return it for a definitive refusal ( disabled account, revoked credential ).
   * - 'unavailable', a throw or a timeout: the source could not decide ( eg. its store is down ); a throw
   *   is read as 'unavailable', never as a refusal. The connection
   *   keeps running for ONE more `revalidateMs` grace window and is asked again; when that answer is
   *   not 'valid' either, it is refused and closed. Commands are served during the grace window.
   *
   * `check` tells what triggered the check and whether the client was active since the last 'valid' one; the default
   * hands it to `authenticate`. It is optional, so a source that overrides this method with two parameters still compiles.
   */
  public async revalidate(handshake: ISocketHandshake, principal: Principal, check: ISocketRevalidation = { trigger: 'sweep', active: false }): Promise<SocketRevalidationResult> {
    let again: Principal | null;
    try {
      again = await this.authenticate(handshake, check);
    } catch (err) {
      // a throttled refusal ( retryAfterMs ) says "not now", not "no"
      const refused = err instanceof AuthenticationFailed || (err instanceof SocketException && err.code === 'unauthenticated' && err.retryAfterMs === undefined);
      return refused ? 'invalid' : 'unavailable';
    }

    return again !== null && principalKey(again) === principalKey(principal) ? { status: 'valid', principal: again } : 'invalid';
  }
}

/**
 * Adds keys to the store of every call of a connection: commands, events, connect and disconnect hooks. Each
 * registered one is asked once, in the handshake, after the principal is known; a throw refuses the connection.
 * The keys are kept in `socket.data`, which connection state recovery restores, so a recovered connection keeps them.
 */
export abstract class SocketConnectionContext {
  public abstract establish(handshake: ISocketHandshake, principal: Principal): Promise<Readonly<Record<string, unknown>>>;

  /**
   * Asked when a connection comes back through connection state recovery, which skips the handshake: false refuses the
   * recovery and forces a full handshake. `context` is what `establish` returned for the connection. Absent: always true.
   */
  public restorable?(context: Readonly<Record<string, unknown>>, principal: Principal): Promise<boolean>;
}

/**
 * What the handshake checked, kept in `socket.data.client`. Connection state recovery restores it and
 * skips the handshake middleware, so a recovered connection reads these, never its new `auth`.
 */
export interface ISocketClientState {
  clientId: string;
  protocol: number;
}

/** Kept in `socket.data.auth`, which connection state recovery restores after a short drop. */
export interface ISocketAuthState {
  principal: Principal;
  /** name of the source that resolved the principal; null for UNATTENDED */
  source: string | null;
  /** ms epoch of the last successful check */
  checkedAt: number;
  /** ms epoch of an 'unavailable' answer not yet followed by a 'valid' one: the connection is in its grace window */
  unavailableSince?: number;
  /** ms epoch of the last command, event or reconnect of the client; absent before the first one, and in a state stored by an older version */
  activeAt?: number;
}

/** Supplies the node http(s) server socket.io attaches to. */
export abstract class SocketHttpHost {
  public abstract server(): Promise<HttpNodeServer | HttpsNodeServer>;
}

export const SOCKET_CONTROLLER_DESCRIPTOR = Symbol('SOCKET_CONTROLLER_DESCRIPTOR');

export type SocketHandlerKind = 'unknown' | 'command' | 'event' | 'connect' | 'disconnect';

export interface ICommandOptions {
  /** ajv schema for the payload; wins over the `@Payload` schema and the DTO's `@Schema` */
  schema?: object;
  /** server-side deadline; the earlier of this and the client's `deadline` applies */
  timeoutMs?: number;
  /** replay by principal, clientId and idempotencyKey; a durable command also needs ordered: 'client'; a stream handler cannot be idempotent */
  idempotent?: boolean;
  /** serial queue per connection, or per principal and clientId across reconnects; a stream handler cannot be ordered */
  ordered?: 'connection' | 'client';
}

export interface IEventOptions {
  schema?: object;
}

export interface ISocketParameter {
  Index: number;
  /** extractor resolved from DI */
  Type: Class<SocketArg>;
  /** design:paramtypes entry */
  RuntimeType: unknown;
  Schema: object | null;
  Options?: unknown;
}

/** One `@UseSocketMiddleware(Type, ...options)` declaration. */
export interface ISocketMiddlewareDescriptor {
  Type: Class<SocketMiddleware>;
  Options: unknown[];
}

export interface ISocketHandlerDescriptor {
  /** 'unknown' until a handler decorator runs; registration refuses it */
  Kind: SocketHandlerKind;
  Method: string | symbol;
  /** name without the controller prefix */
  Name: string;
  Options: ICommandOptions;
  Parameters: Map<number, ISocketParameter>;
  /** one group per @SocketPolicy call: AND inside a group, OR across groups */
  Policies: IPolicyGroup[];
  /** `@UseSocketMiddleware` on the method, in decorator application order */
  Middlewares?: ISocketMiddlewareDescriptor[];
}

export interface ISocketControllerDescriptor {
  Prefix: string | null;
  Policies: IPolicyGroup[];
  /** `@UseSocketMiddleware` on the class, in decorator application order */
  Middlewares?: ISocketMiddlewareDescriptor[];
  Handlers: Map<string | symbol, ISocketHandlerDescriptor>;
  /** Set by `@SocketController(prefix, { contract })`; checked against the manifest when `system.manifest.mode` is not `off` */
  Contract?: SocketContract<ContractShape>;
  /** Set by `@SocketController`; tells apart classes of the same name and prefix in the manifest. */
  SourceFile?: string;
}

export interface IRegisteredHandler {
  /** prefix + '.' + name */
  readonly fullName: string;
  readonly controller: BaseSocketController;
  readonly descriptor: ISocketHandlerDescriptor;
  readonly policies: IResolvedRoutePolicies;
  /** Set at registration for a handler of a contract-bound controller; throws the error the client receives */
  contractValidator?: (payload: unknown) => void;
  /** Set at registration when the manifest derived a schema for the `@Payload` type and no contract applies; an explicit schema wins over it */
  payloadValidator?: (payload: unknown) => void;
  /** Set at registration from the middlewares' `refuseStream`: the word of the highest Order that refused. */
  readonly streamRefusal?: string;
  /** Set at registration: the command's middleware chain, the enabled ones in Order. */
  readonly middlewares?: readonly SocketMiddleware[];
}

/**
 * The AsyncLocalStorage store of one call ( D14 ). `Principal` is the key authz-v3's
 * `AuthzService.current()` and `runAs` read ( F4 `IAuthzAsyncStorage`, as http's `req.storage.Principal` );
 * `AuthnPrincipal` is authn's hand-off key: the principal when a source resolved it, else null.
 */
export interface ISocketCallStorage extends IAuthnPrincipalStorage, IAuthzAsyncStorage {
  Principal: Principal;
  /** written by SocketAccessPolicy, as authz-http's AccessPolicy writes req.storage.AuthzDecision */
  AuthzDecision?: Decision;
  /** The claim's `scopedKey`, while the command of a claimed idempotency key runs; as http's `req.storage.IdempotencyKey`. */
  IdempotencyKey?: string;
  [key: string]: unknown;
}

/** What argument extractors, policies and hooks see of one call. */
export interface ISocketCallContext {
  readonly kind: SocketHandlerKind;
  readonly connection: SocketConnection;
  handler?: IRegisteredHandler;
  readonly payload: unknown;
  readonly signal: AbortSignal;
  /** disconnect reason, for @OnDisconnect hooks */
  readonly reason?: string;
  /** ambient AsyncLocalStorage store of the call */
  readonly storage: ISocketCallStorage;
}

/** Extracts one handler argument. Implementations are resolved from DI by class. */
export abstract class SocketArg {
  public abstract extract(ctx: ISocketCallContext, param: ISocketParameter): Promise<unknown>;
}

/** Per-connection pipeline state. */
export interface IConnectionRuntime {
  readonly connection: SocketConnection;
  readonly bucket: TokenBucket;
  /** commands past the in-flight stage */
  inFlight: number;
  /** events counted against maxInFlightEventsPerConnection, from arrival until their handler settles */
  eventsInFlight: number;
  /** stream replies open on this connection, from the stream reply until their end or fail frame */
  streams: number;
  /** running commands by request id, for cancel / disconnect / shutdown */
  readonly running: Map<string, ISocketCommandContext>;
  /** settles, never rejects, when the connect hooks are done or `hooks.connectTimeoutMs` has passed */
  ready: Promise<void>;
  /** ms epoch of the last warn about a dropped event or command frame */
  warnedAt?: number;
}

export interface ISocketCommandContext extends ISocketCallContext {
  readonly kind: 'command';
  readonly request: CommandRequest;
  readonly runtime: IConnectionRuntime;
  readonly receivedAt: number;
  /** set by the arguments stage */
  args?: unknown[];
  /** the refusal of the rate token the dispatcher took when the frame arrived; the rate stage throws it */
  rateRefusal?: unknown;
  /** set by the idempotency stage when it runs the command under a key, for custom stages; it is also an outcome recorder */
  idempotency?: ISocketIdempotencyClaim;
  /** fires `signal`; the dispatcher replies with `reason` at once */
  abort(reason: SocketException): void;
  /** keeps the earliest of all armed deadlines, counted from `receivedAt` */
  armDeadline(ms: number | undefined): void;
  /** True from the moment the dispatcher calls the handler. */
  readonly handlerStarted: boolean;
  /**
   * Set by a stage whose handler may commit any moment once started: the shutdown drain's first abort
   * ( abortAll with spareStarted ) leaves the command running once `handlerStarted`.
   */
  drainGrace: boolean;
  addOutcomeRecorder(recorder: ISocketOutcomeRecorder): void;
  /** Settles every recorder with the outcome; a recorder's failure is swallowed, because the stage that owns it answers it. */
  recordOutcome(outcome: CommandOutcome): Promise<void>;
  /** The pipeline gave up on a handler that still runs: every recorder settles once `running` does. */
  detachOutcome(running: Promise<unknown>): void;
}

/** What a middleware's `onAfter` sees: the outcome so far, on the way out of the chain. */
export interface ISocketReplyContext extends ISocketCommandContext {
  /** The result so far; set it to change what the outer middlewares and the client get. Ignored on an error. */
  result?: unknown;
  /** The error the outcome is, when it is one. */
  readonly error?: unknown;
}

/** What a middleware's `onFinish` sees once the reply is out and the chain settled. */
export interface ISocketFinishContext extends ISocketCommandContext {
  /** An abort ( cancel, deadline, disconnect, shutdown, a lost lease ) answered the command or ended its stream. */
  readonly aborted: boolean;
  readonly result?: unknown;
  readonly error?: unknown;
}

/** What a middleware may declare about a command when it is registered. */
export interface ISocketStageRegistration {
  /**
   * The command cannot reply with a stream while this stage applies. `what` completes both refusals:
   * "Socket command X ( C::m ) is <what> and replies with a stream; <what> commands cannot stream" at registration,
   * "<what> command X cannot reply with a stream" at run time. The stage with the highest Order wins.
   */
  refuseStream(what: string): void;
}

/** An outer middleware's record of the command's outcome, which an inner one that serialises commands settles before it lets the next one run. */
export interface ISocketOutcomeRecorder {
  settle(outcome: CommandOutcome): Promise<unknown>;
  detach(running: Promise<unknown>): void;
}

/**
 * A step of the command pipeline, with the hook meanings of http's `HttpMiddleware`. Global ones register with
 * `@Injectable(SocketMiddleware)`; `@UseSocketMiddleware(Type, ...options)` mounts one on a controller or a command.
 * Each command's chain is its enabled middlewares in ascending `Order`.
 *
 * State is shared, never copied: every middleware, the argument extractors, the policies and the handler see the same
 * `ctx` and `ctx.storage` for the whole command. Unlike http, every hook runs inside the call's AsyncLocalStorage
 * context, so a service called from a hook reads the same store.
 */
export abstract class SocketMiddleware extends AsyncService {
  /** Ascending; the built-in stages sit at {@link STAGE_ORDER}. */
  public abstract readonly Order: number;

  /** Whether the middleware runs on this command; called once per command at startup. */
  public isEnabled(_handler: IRegisteredHandler): boolean {
    return true;
  }

  /**
   * Called once for every command it is enabled on by SocketHandlerRegistry.build(), in ascending Order, once every
   * controller registered ( names unique, policies resolved, contract and payload validators attached ) and before
   * socket.io attaches. A throw fails the build with an InvalidOperation naming the middleware and the command.
   */
  public onRegister?(handler: IRegisteredHandler, registration: ISocketStageRegistration): void | Promise<void>;

  /**
   * Before the later middlewares and the handler. A returned value other than `undefined` ( `null` included ) answers
   * the command: nothing after this middleware runs; the `onAfter` of every entered middleware, this one included, sees it.
   */
  public onBefore?(ctx: ISocketCommandContext): unknown;

  /**
   * On the way out, inner first, before the outer middlewares see the outcome; also after an abort answered the client.
   * Set `ctx.result` to change the result; a throw turns the outcome into that error.
   */
  public onAfter?(ctx: ISocketReplyContext): void | Promise<void>;

  /** Once the reply is sent ( a stream: once it ended ) and the chain settled, inner first; not awaited by the next one. A throw is logged. */
  public onFinish?(ctx: ISocketFinishContext): void | Promise<void>;

  /**
   * Wraps this middleware's `onBefore`, the later middlewares, the handler and its own `onAfter`. `proceed()` runs them
   * once and settles with the result or the error; a second call rejects with `internal`. When the command was aborted
   * before its handler started, it rejects with SocketClientGone ( `beforeHandler: true`, the abort reason as `cause` ),
   * also when a later middleware was waiting ( connect hooks, an idempotency join, the ordering queue, where it rejects
   * only when the command's turn comes ). After the handler started, an abort does not interrupt it; only an ordered
   * command cut loose after `ordering.abortGraceMs` rejects, with the bare abort reason. Not calling it ends the chain:
   * the returned value is the result.
   */
  public onAround?(ctx: ISocketCommandContext, proceed: () => Promise<unknown>): Promise<unknown>;
}

/**
 * Spec §5.2 order. 320 waits for the connect hooks; 350 is W1's principal re-check ( Task 10A, D16 ); 500 is W3's idempotency stage.
 * Ordering ( 550 ) comes before policies and arguments, so they see the state the command's predecessors left: a durable edit
 * pipelined behind its create would otherwise be hydrated before the create ran, and its not_found stored as final.
 * Idempotency comes before the policies too, unlike http's policy gate: a resend must get the outcome of the run it
 * repeats, which a policy checking the state as it is now ( a committed delete's row is gone ) would refuse.
 */
export const STAGE_ORDER = {
  Size: 100,
  Rate: 200,
  InFlight: 300,
  Ready: 320,
  Authentication: 350,
  Lookup: 400,
  Idempotency: 500,
  Ordering: 550,
  Policies: 600,
  Arguments: 700,
} as const;

/** What an idempotent command replays: its result, or the error it failed with for good. */
export type IdempotentReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: SocketError };

/** A command's outcome as the pipeline saw it. */
export type CommandOutcome = { readonly result: unknown } | { readonly error: unknown };

/** The idempotency stage's hold on one key while its command runs. */
export interface ISocketIdempotencyClaim {
  /**
   * Records the outcome once: a result or a final error is stored, a retryable or unauthenticated error or the call's own
   * abort releases the key, except a shutdown abort after the handler started, which leaves it running. Later calls get the first answer.
   * Null: released, left running, or detached.
   * A result is answered in its wire ( JSON ) form, and still answered when the store cannot keep it.
   */
  settle(outcome: CommandOutcome): Promise<IdempotentReply | null>;
  /** The pipeline gave up on a handler that still runs: the key stays running until `running` settles, and `settle` answers null. */
  detach(running: Promise<unknown>): void;
  /** Aborted once the key's lease is lost, or a crash stopped its renewal: another instance may run the command now. */
  readonly lease?: AbortSignal;
  /** The command's handler started: from then on an abort marked by `outcomeUnknownAfter` keeps the key running. */
  readonly started: boolean;
  /** The key the store holds for the claim, the SHA-256 hex of `@spinajs/idempotency`'s `idempotencyKey()`. */
  readonly scopedKey: string;
}
