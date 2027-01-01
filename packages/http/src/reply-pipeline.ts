import type { AsyncLocalStorage } from 'node:async_hooks';
import type express from 'express';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log } from '@spinajs/log';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { isThenable } from '@spinajs/util';
import type { HttpMiddleware, IActionLocalStoregeContext, IFinishContext, IMiddlewareContext, IReplyContext, IRouteInvocation, Request, Response } from './interfaces.js';
import { markStage, noteRouteError } from './errors/on-error.js';
import { excludeFromCapture, responseCaptureOf } from './response-capture.js';
import type { IRouteMatch, RouteIndex } from './route-index.js';
import { isResponse } from './guards.js';
import { redactUrl, urlPath } from './util/redact-url.js';
import { guardResponseContract } from './contract.js';
import type { ContractRoute } from './contract.js';

/** The reply an error gets, and the error that reply answers (an error handler may have replaced the original). */
export interface IErrorReply {
  readonly response: Response;
  readonly error: unknown;
}

/** Produces the error reply a throwing `onAfter` turns the reply into (D8). */
export type ErrorReplier = (error: unknown) => Promise<IErrorReply>;

/** Route hooks run before server hooks, in both lists inner (last entered) first. */
export type MiddlewareScope = 'route' | 'server';

export interface ISendReplyOptions {
  /** The error the reply answers; hooks see it as `ctx.error`. */
  readonly error?: unknown;
  /** Used for a throwing `onAfter` when no route set its own error replies. */
  readonly errorReply?: ErrorReplier;
}

/** What only the framework's own senders say about a reply. */
export interface IDeliverOptions extends ISendReplyOptions {
  /** The container whose `http.contractTesting` checks the reply; else the route's, else the root container. */
  readonly container?: IContainer;
  /**
   * false: the reply is not the route's own answer (the error map's, the global error answer, one sent in place),
   * so the contract check holds it to the problem document schema only, never to the route's response schema.
   */
  readonly routeContract?: boolean;
}

interface IEntered {
  readonly scope: MiddlewareScope;
  readonly middleware: HttpMiddleware;
  readonly context: IMiddlewareContext;
}

interface IRouteScope {
  readonly context: IRouteInvocation;
  readonly container?: IContainer;
  /** The route whose response schema contract testing applies. */
  readonly contract?: ContractRoute;
  readonly storage?: AsyncLocalStorage<IActionLocalStoregeContext>;
  readonly errorReply?: ErrorReplier;
}

interface IReplyState {
  readonly entered: IEntered[];
  route?: IRouteScope;
  /** onAfter hooks not run yet; built when the first reply starts, so a later reply never re-runs one. */
  pending?: IEntered[];
  /** A throwing onAfter already turned the reply into an error reply: a further throw is only logged. */
  converted: boolean;
  watching: boolean;
  /** Set once `finish` or `close` fired. */
  aborted?: boolean;
  early?: Response;
  /** The early answer is a replay found before the policy gate, the one answer the gate lets through unchecked. */
  replayBeforePolicy?: boolean;
  replyError?: { error: unknown };
  /** The error the sent reply answers, after any onAfter turned it. */
  answered?: { error: unknown };
  /** A reply went into the pipeline. */
  started?: boolean;
  /** A reply was sent in place of the route's (a deadline answer): every later one is dropped. */
  final?: boolean;
  /** The one context every server hook of the request gets; with the route fields once a route matched. */
  server?: IMiddlewareContext;
  routedServer?: IMiddlewareContext;
  /** Where the server hooks' context looks up the route before routing. */
  routes?: RouteIndex;
  /** The pattern of the static mount serving the request (`/public/*`), for logs, labels and spans in place of its path. */
  staticMount?: string;
  /** {@link routePathOf}'s lookup, kept while method and path stay the same: a 404 asks for it from several hooks. */
  routePath?: { readonly key: string; readonly path: string | undefined };
  /** The action handler runs: only its end settles the request. */
  acting?: boolean;
  settlement?: Settlement;
  /** Made when the first onFinish context is, so a request no onFinish asks about allocates no promise. */
  settled?: Promise<Settlement>;
  resolveSettled?: (settlement: Settlement) => void;
}

type Settlement = Awaited<IFinishContext['settled']>;

const STATE = Symbol('replyPipeline');

const httpLog = () => DI.resolve(Log, ['http']);

const nameOf = (m: HttpMiddleware) => m.constructor.name;

const newState = (): IReplyState => ({ entered: [], converted: false, watching: false });

// A response without `locals` (a bare stub driving a hook directly) gets a state of its own.
function stateOf(res: express.Response): IReplyState {
  const locals = res.locals as Record<symbol, IReplyState | undefined> | undefined;
  return locals ? (locals[STATE] ??= newState()) : newState();
}

/** Called by the route chain's first handler: the context every route hook gets, the action's store and error replies. */
export function beginRoute(res: express.Response, scope: IRouteScope): void {
  const state = stateOf(res);
  state.route = scope;
}

export function routeContextOf(res: express.Response): IRouteInvocation | undefined {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.route?.context;
}

/** Stands for the path of a request no route serves, wherever the path would be logged, labelled or traced. */
export const UNMATCHED_PATH = '<unmatched>';

// The methods a controller route is declared with (`RouteType`); HEAD is served by GET routes.
const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

/**
 * The mounted path of the route serving the request (`/reset/:token`): the router's match, else, before routing or for
 * a 404, the `RouteIndex` match, for the request's method first, then for any other. Undefined when no route matches.
 */
export function routePathOf(req: express.Request): string | undefined {
  const state = req.res ? (req.res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE] : undefined;
  if (state?.route === undefined && state?.staticMount !== undefined) {
    return state.staticMount;
  }
  const name = state?.route?.context.path ?? (state?.routes ? indexedRoutePath(state, state.routes, req) : undefined);
  return name === undefined ? undefined : name.slice(name.indexOf(' ') + 1);
}

function indexedRoutePath(state: IReplyState, routes: RouteIndex, req: express.Request): string | undefined {
  const key = `${req.method} ${req.path}`;
  if (state.routePath?.key !== key) {
    let match = routes.match(req.method, req.path);
    for (const method of ROUTE_METHODS) {
      if (match) break;
      if (method !== req.method) match = routes.match(method, req.path);
    }
    state.routePath = { key, path: match?.path };
  }
  return state.routePath.path;
}

// Sorted, as Express sorts the `Allow` list of its automatic OPTIONS answer.
const ALLOW_CANDIDATES = ['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT'];

/**
 * The methods the routes of the request's path are served with, as Express's automatic OPTIONS answer lists them (HEAD
 * with GET); undefined when no route serves the path, or when one serves it with the request's own method.
 */
export function allowedMethodsOf(req: express.Request): string[] | undefined {
  const routes = req.res ? stateOf(req.res).routes : undefined;
  if (!routes || routePathOf(req) === undefined) {
    return undefined;
  }
  const allowed = ALLOW_CANDIDATES.filter((method) => routes.match(method, req.path) !== undefined);
  return allowed.length === 0 || allowed.includes(req.method) ? undefined : allowed;
}

/**
 * The request URL for log lines and error messages: {@link redactUrl}, with the path replaced by {@link routePathOf},
 * as a path parameter can carry a secret (`/reset/:token`), or by {@link UNMATCHED_PATH} when no route matches.
 */
export function loggableUrl(req: express.Request): string {
  const url = redactUrl(req.originalUrl);
  return (routePathOf(req) ?? UNMATCHED_PATH) + url.slice(urlPath(url).length);
}

/**
 * Records that the chain entered `middleware`: only entered middlewares get onAfter and onFinish. A middleware entered
 * after the client went away gets its onFinish at once.
 */
export function enterMiddleware(res: express.Response, scope: MiddlewareScope, middleware: HttpMiddleware, context: IMiddlewareContext): void {
  const state = stateOf(res);
  const entry: IEntered = { scope, middleware, context };
  state.entered.push(entry);

  if (!middleware.onFinish) {
    return;
  }
  if (state.aborted !== undefined) {
    const aborted = state.aborted;
    setImmediate(() => runFinish(state, [entry], aborted));
    return;
  }
  watchFinish(res, state);
}

/** An onBefore answered: the later middlewares and the action step aside, the route's sender sends `response`. */
export function answerEarly(res: express.Response, response: Response): void {
  stateOf(res).early = response;
  res.locals.response = response;
}

export function answeredEarly(res: express.Response): boolean {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.early !== undefined;
}

/** A route middleware (`@Idempotent`) that may answer from a stored reply before the policy gate; mounted right before it. */
export const REPLAY_BEFORE_POLICY = Symbol('replayBeforePolicy');

export interface IReplaysBeforePolicy {
  /** The stored reply of the very request this principal already sent and was authorized for, or undefined. */
  [REPLAY_BEFORE_POLICY](ctx: IRouteInvocation): Promise<Response | undefined>;
}

export const replaysBeforePolicy = <T extends object>(m: T): m is T & IReplaysBeforePolicy => typeof (m as Partial<IReplaysBeforePolicy>)[REPLAY_BEFORE_POLICY] === 'function';

/** {@link answerEarly} for a replay found before the policy gate, which then does not run. */
export function answerReplayBeforePolicy(res: express.Response, response: Response): void {
  const state = stateOf(res);
  state.early = response;
  state.replayBeforePolicy = true;
  res.locals.response = response;
}

export function repliedBeforePolicy(res: express.Response): boolean {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.replayBeforePolicy === true;
}

/** Hands an error handler's answer, and the error it answers, to the route's sender. */
export function setErrorReply(res: express.Response, response: Response, error: unknown): void {
  stateOf(res).replyError = { error };
  res.locals.response = response;
}

export function replyErrorOf(res: express.Response): { error: unknown } | undefined {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.replyError;
}

/** The error the reply sent through the pipeline answers, when it was an error reply. */
export function answeredErrorOf(res: express.Response): unknown {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.answered?.error;
}

const settlementOf = (error: unknown): Settlement => (error === undefined ? {} : { error });

function settleRequest(state: IReplyState, settlement: Settlement): void {
  if (state.settlement) return;
  state.settlement = settlement;
  state.resolveSettled?.(settlement);
}

function settledOf(state: IReplyState): Promise<Settlement> {
  return (state.settled ??= state.settlement ? Promise.resolve(state.settlement) : new Promise<Settlement>((resolve) => (state.resolveSettled = resolve)));
}

/** Called by the action handler before it extracts the arguments: from now on only {@link actionEnded} settles the request. */
export function actionStarted(res: express.Response): void {
  stateOf(res).acting = true;
}

/** The action handler ended; `failure` holds what it threw. */
export function actionEnded(res: express.Response, failure?: { error: unknown }): void {
  const state = stateOf(res);
  state.acting = false;
  settleRequest(state, failure ? { error: failure.error } : {});
}

function settleUnlessActing(state: IReplyState, error: unknown): void {
  if (!state.acting) settleRequest(state, settlementOf(error));
}

/** The chain answered or stopped without the action: settles the request with `error`, unless the action runs. */
export function endedWithoutAction(res: express.Response, error?: unknown): void {
  settleUnlessActing(stateOf(res), error);
}

/** Called by `StaticFiles` while a static mount handles the request (`/public/*`), with undefined when it passes it on. */
export function serveStaticAt(res: express.Response, mount: string | undefined): void {
  stateOf(res).staticMount = mount;
}

/** Called by HttpServer's first handler: the server hooks of the request get the route `routes` matches. */
export function lookUpRoutesIn(res: express.Response, routes: RouteIndex): void {
  stateOf(res).routes = routes;
}

/** The context of the server hooks of this request, made once. */
export function serverContextOf(req: express.Request, res: express.Response): IMiddlewareContext {
  const state = stateOf(res);
  return (state.server ??= state.routes ? preRoutedContext(req, res, state.routes) : { req, res, storage: (req as Request).storage });
}

const preRouted = new WeakSet<IMiddlewareContext>();

// A spread would run the pre-routing lookup of an unrouted request; copying the getters keeps it lazy.
function extendContext<T extends object>(base: IMiddlewareContext, extra: T): IMiddlewareContext & T {
  if (!preRouted.has(base)) return { ...base, ...extra };
  return Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(base)), extra) as IMiddlewareContext & T;
}

// Looked up on read, not per request: most requests have no server middleware asking. Kept while method and path stay
// the same, so a middleware rewriting req.url or req.method gets the route for the new one. Own enumerable getters, so a
// spread copies the match.
function preRoutedContext(req: express.Request, res: express.Response, routes: RouteIndex): IMiddlewareContext {
  let match: IRouteMatch | undefined;
  let key: string | undefined;
  const matched = () => {
    const current = `${req.method} ${req.path}`;
    if (key !== current) {
      key = current;
      match = routes.match(req.method, req.path);
    }
    return match;
  };
  const context: IMiddlewareContext = {
    req,
    res,
    storage: (req as Request).storage,
    get route() {
      return matched()?.route;
    },
    get controller() {
      return matched()?.controller;
    },
    get path() {
      return matched()?.path;
    },
  };
  preRouted.add(context);
  return context;
}

// The route the router matched replaces the pre-routing match in the server onAfter and onFinish hooks.
function hookContext(state: IReplyState, entry: IEntered): IMiddlewareContext {
  if (entry.scope !== 'server' || !state.route) {
    return entry.context;
  }
  const { route, controller, path } = state.route.context;
  if (state.routedServer?.route !== route) {
    const { req, res, storage } = entry.context;
    state.routedServer = { req, res, storage, route, controller, path };
  }
  return state.routedServer;
}

function watchFinish(res: express.Response, state: IReplyState): void {
  if (state.watching) {
    return;
  }
  state.watching = true;

  const settle = (aborted: boolean) => {
    state.aborted = aborted;
    // a response that finished while no action runs is the chain's whole answer; after an abort the chain may go on
    if (!aborted) settleUnlessActing(state, state.answered?.error);
    return state.entered.slice();
  };

  // finish and close fire once: a response that already ended (a client gone during an earlier onBefore) fires neither again
  if (res.writableFinished || res.destroyed || res.closed) {
    const entries = settle(!res.writableFinished);
    const aborted = state.aborted!;
    setImmediate(() => runFinish(state, entries, aborted));
    return;
  }

  const onEvent = (event: 'finish' | 'close') => {
    res.off('finish', onFinish);
    res.off('close', onClose);
    const entries = settle(event === 'close' && !res.writableFinished);
    runFinish(state, entries, state.aborted!);
  };
  const onFinish = () => onEvent('finish');
  const onClose = () => onEvent('close');
  res.once('finish', onFinish);
  res.once('close', onClose);
}

/** The entries having `hook`, route ones then server ones, each inner (last entered) first. */
function innerFirst(entries: readonly IEntered[], hook: 'onAfter' | 'onFinish'): IEntered[] {
  const route: IEntered[] = [];
  const server: IEntered[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.middleware[hook]) {
      (entry.scope === 'route' ? route : server).push(entry);
    }
  }
  return server.length === 0 ? route : route.concat(server);
}

// Started in order without awaiting each other: a slow async onFinish (an audit write) must not hold back the access
// log or the metrics of the same request.
function runFinish(state: IReplyState, entries: readonly IEntered[], aborted: boolean): void {
  for (const entry of innerFirst(entries, 'onFinish')) {
    const failed = (error: unknown) => httpLog().error({ error, middleware: nameOf(entry.middleware) }, 'onFinish of ${middleware} failed');
    try {
      const result = inScope(state, entry, () => entry.middleware.onFinish!(extendContext(hookContext(state, entry), { aborted, settled: settledOf(state) })));
      if (isThenable(result)) {
        Promise.resolve(result).catch(failed);
      }
    } catch (error) {
      failed(error);
    }
  }
}

// D9: route hooks run inside the AsyncLocalStorage context the action ran in.
function inScope<T>(state: IReplyState, entry: IEntered, fn: () => T): T {
  const storage = entry.scope === 'route' ? state.route?.storage : undefined;
  return storage ? storage.run(entry.context.storage, fn) : fn();
}

/**
 * The reply pipeline: every framework reply goes out through here. It runs the onAfter hooks of the entered middlewares
 * not run yet (route ones, then server ones, inner first), then `response.execute()`.
 *
 * A throwing onAfter turns the reply into the error reply for its error; the remaining hooks see that reply. A throw
 * once the reply was turned is logged. When the headers are already sent (an action answered `res` itself), no
 * onAfter runs. A reply coming after one sent in place of the route's (a `RequestDeadline` 504) is dropped. Rejects
 * only when sending fails.
 */
export function sendReply(req: express.Request, res: express.Response, response: Response, options: ISendReplyOptions = {}): Promise<void> {
  return deliverReply(req, res, response, options);
}

/** {@link sendReply} for the framework's own senders. */
export function deliverReply(req: express.Request, res: express.Response, response: Response, options: IDeliverOptions = {}): Promise<void> {
  const state = stateOf(res);
  if (state.final) {
    httpLog().debug({ url: loggableUrl(req) }, 'A reply for ${url} was dropped: the request was already answered in its place');
    return Promise.resolve();
  }
  state.started = true;
  return send(req, res, state, response, options);
}

/** Whether a reply went into the pipeline, or the headers were sent. */
export function replyStarted(res: express.Response): boolean {
  return res.headersSent || stateOf(res).started === true;
}

/** Whether a reply was sent in place of the route's, so a later one is dropped. */
export function repliedInPlace(res: express.Response): boolean {
  return (res.locals as Record<symbol, IReplyState | undefined> | undefined)?.[STATE]?.final === true;
}

/**
 * Sends `response` in place of the reply still to come (a deadline answer): every later `sendReply()` of the request
 * is dropped, so an action answering late does not write to a response already sent, and the rest of the chain steps
 * aside as after an early answer. Callers check `replyStarted()` first.
 */
export function sendReplyInPlace(req: express.Request, res: express.Response, response: Response, options: ISendReplyOptions = {}): Promise<void> {
  const state = stateOf(res);
  state.final = true;
  state.started = true;
  state.early = response;
  // answers for the server, not the route: only a problem document is checked
  return send(req, res, state, response, { ...options, routeContract: false });
}

async function send(req: express.Request, res: express.Response, state: IReplyState, response: Response, options: IDeliverOptions): Promise<void> {
  settleUnlessActing(state, options.error);

  const pending = (state.pending ??= innerFirst(state.entered, 'onAfter'));
  const hooked = !res.headersSent && pending.length > 0 ? await runAfterHooks(req, res, state, response, options, pending) : undefined;
  const { response: current, error } = hooked ?? { response, error: options.error };

  if (error !== undefined) {
    state.answered = { error };
  }

  guardResponseContract(res, options.container ?? state.route?.container ?? DI.RootContainer, options.routeContract === false ? undefined : state.route?.contract);

  try {
    const callback = await current.execute(req, res);
    if (callback) {
      await callback(req, res);
    }
  } catch (err) {
    // the error reply the caller answers this failure with must not carry what the hooks set for the failed reply,
    // eg. a Cache-Control that lets a cache keep the error
    if (hooked && !res.headersSent) {
      restoreWatched(res, hooked.watch);
    }
    throw err;
  }
}

/** Runs the pending onAfter hooks: the reply they leave, the error it answers, and the headers they set. */
async function runAfterHooks(req: express.Request, res: express.Response, state: IReplyState, response: Response, options: IDeliverOptions, pending: IEntered[]): Promise<IErrorReply & { readonly watch: IHeaderWatch }> {
  let current = response;
  let error = options.error;
  // only a captured reply needs to know which of its headers are the route's own
  const ownHeadersOf = responseCaptureOf(res) !== undefined ? headerNamesOf : () => undefined;
  let own = ownHeadersOf(current);
  const watch = watchHeaderWrites(res);
  // the hooks of one scope share one base context, so they share one reply context, updated between them
  let ctx: (IReplyContext & { error?: unknown }) | undefined;
  let ctxBase: IMiddlewareContext | undefined;
  try {
    for (let entry = pending.shift(); entry; entry = pending.shift()) {
      const base = hookContext(state, entry);
      if (!ctx || ctxBase !== base) {
        ctxBase = base;
        ctx = extendContext(base, { response: current, error });
      } else {
        ctx.response = current;
        ctx.error = error;
      }
      try {
        const replyCtx = ctx;
        const result = inScope(state, entry, () => entry.middleware.onAfter!(replyCtx));
        if (isThenable(result)) {
          await result;
        }
        const replaced = replyOf(entry, ctx);
        if (replaced !== current) {
          current = replaced;
          own = ownHeadersOf(current);
        }
      } catch (err) {
        const turned = await turnIntoErrorReply(req, res, state, entry, err, options, (makeReply) => withoutWatched(res, watch, makeReply));
        if (turned) {
          current = turned.response;
          own = ownHeadersOf(current);
          error = turned.error;
        }
      }
    }
  } finally {
    stopWatching(res, watch);
  }
  keepHeadersSetByHooks(res, watch.names, current, own);
  return { response: current, error, watch };
}

/** The reply the onAfter of `entry` left: the one it got, or the one it put into the context. */
function replyOf(entry: IEntered, ctx: IReplyContext): Response {
  if (!isResponse(ctx.response)) {
    throw new UnexpectedServerError(`${nameOf(entry.middleware)}.onAfter set ctx.response to something that is not a Response`);
  }
  return ctx.response;
}

/**
 * Makes an error reply: headers the hooks set for the reply that failed must not go out with it, and those the error
 * handlers set are its own, so they are not watched.
 */
async function withoutWatched<T>(res: express.Response, watch: IHeaderWatch, makeReply: () => Promise<T>): Promise<T> {
  restoreWatched(res, watch);
  watch.paused = true;
  try {
    return await makeReply();
  } finally {
    watch.paused = false;
  }
}

function headerNamesOf(response: Response): Set<string> {
  const names = new Set<string>();
  if (typeof response.setHeader === 'function') {
    for (const h of response.headers) {
      names.add(h.Name.toLowerCase());
    }
  }
  return names;
}

type SetHeader = (this: express.Response, name: string, value: number | string | readonly string[]) => express.Response;

interface IHeaderWriter {
  setHeader: SetHeader;
}

interface IHeaderWatch {
  readonly setHeader: SetHeader;
  /** Lower-case names of the headers set on `res` while watched, and the value each had before its first write. */
  readonly names: string[];
  readonly previous: unknown[];
  paused: boolean;
}

const WATCH = Symbol('headerWatch');

type Watched = express.Response & { [WATCH]?: IHeaderWatch };

// One function for every request, reading the watch from `res`: no closure is made per reply.
function watchedSetHeader(this: Watched, name: string, value: number | string | readonly string[]): express.Response {
  const watch = this[WATCH]!;
  if (!watch.paused) {
    const key = name.toLowerCase();
    if (!watch.names.includes(key)) {
      watch.names.push(key);
      watch.previous.push(this.getHeader(key));
    }
  }
  return watch.setHeader.call(this, name, value);
}

/**
 * Records the headers set on `res` until `stopWatching()`; express's `set`, `header`, `append` and `cookie` all end in
 * `setHeader`. `setHeader` is put back by assignment, never `delete`: a deleted property puts `res` into dictionary
 * mode, which slows every later property access on it and Node's write path for every response.
 */
function watchHeaderWrites(res: Watched): IHeaderWatch {
  const writer: IHeaderWriter = res;
  const watch: IHeaderWatch = { setHeader: writer.setHeader, names: [], previous: [], paused: false };
  res[WATCH] = watch;
  writer.setHeader = watchedSetHeader;
  return watch;
}

function stopWatching(res: Watched, watch: IHeaderWatch): void {
  (res as IHeaderWriter).setHeader = watch.setHeader;
  res[WATCH] = undefined;
}

/** Puts back the value each watched header had before its first watched write, and forgets the writes. */
function restoreWatched(res: express.Response, watch: IHeaderWatch): void {
  watch.names.forEach((name, i) => {
    const value = watch.previous[i];
    if (value === undefined) {
      res.removeHeader(name);
    } else {
      watch.setHeader.call(res, name, value as string | number | readonly string[]);
    }
  });
  watch.names.length = 0;
  watch.previous.length = 0;
}

/**
 * `execute()` sets the response's own headers (`IResponseOptions.Headers`) on `res` and would overwrite a header a hook
 * set on `res` under the same name: those hook headers join the response's, so they win. With a response capture
 * (`own` given), the names the hooks added are kept out of it: an idempotent replay restores the route's own headers
 * only.
 */
function keepHeadersSetByHooks(res: express.Response, written: readonly string[], response: Response, own: Set<string> | undefined): void {
  if (typeof response.setHeader !== 'function') {
    return;
  }
  const headers = response.headers;
  if (headers.length > 0) {
    for (const name of written) {
      // the response's own cookies are appended and its own Vary is joined, so neither overwrites a hook's
      if (name === 'set-cookie' || name === 'vary' || !headers.some((h) => h.Name.toLowerCase() === name)) {
        continue;
      }
      const value = res.getHeader(name);
      if (value !== undefined) {
        response.setHeader(name, value);
      }
    }
  }
  if (!own) {
    return;
  }
  const added = new Set<string>();
  for (const name of written) {
    if (!own.has(name)) {
      added.add(name);
    }
  }
  for (const h of response.headers) {
    const name = h.Name.toLowerCase();
    if (!own.has(name)) {
      added.add(name);
    }
  }
  if (added.size > 0) {
    excludeFromCapture(res, added);
  }
}

async function turnIntoErrorReply(
  req: express.Request,
  res: express.Response,
  state: IReplyState,
  entry: IEntered,
  err: unknown,
  options: ISendReplyOptions,
  around: (makeReply: () => Promise<IErrorReply>) => Promise<IErrorReply>,
): Promise<IErrorReply | undefined> {
  const log = httpLog();
  if (state.converted) {
    log.error({ error: err, middleware: nameOf(entry.middleware), url: loggableUrl(req) }, 'onAfter of ${middleware} failed on the error reply of an earlier onAfter failure; that reply is sent as it is');
    return undefined;
  }
  const errorReply = state.route?.errorReply ?? options.errorReply;
  if (!errorReply) {
    log.error({ error: err, middleware: nameOf(entry.middleware), url: loggableUrl(req) }, 'onAfter of ${middleware} failed and no error reply can be made here; the reply is sent as it is');
    return undefined;
  }

  state.converted = true;
  markStage(res, 'after');
  try {
    const turned = await around(() => errorReply(err));
    noteRouteError(res, turned.error);
    return turned;
  } catch (replyError) {
    log.error({ error: replyError, middleware: nameOf(entry.middleware) }, 'No error reply could be made for the failure of onAfter of ${middleware}; the reply is sent as it is');
    return undefined;
  }
}
