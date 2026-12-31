# Around middlewares

An around middleware is a [route middleware](14-route-middlewares.md) with an `onAround(invocation, proceed)` hook. The hook wraps everything after the middleware: the later middlewares, the action, the error handlers and the reply pipeline.

Use it when the code before and after the route needs one scope, when the middleware may answer instead of the route, or when it must see every outcome; `onBefore`, `onAfter` and `onFinish` are enough for the rest.

## How it works

- `proceed()` runs the rest of the chain and settles when the response finished. It can be called once: a second call rejects, and so does a call after `onAround` settled, for example from a timer.
- Not calling `proceed()` ends the chain, and the middleware answers itself. Send a `Response` with `sendReply(invocation.req, invocation.res, response)` so the entered middlewares' `onAfter` see it; writing `res` directly works too, but skips them. A middleware that neither proceeds nor answers gets a 500. The answer must be sent, or its sending awaited, before the `onAround` promise settles, for example `await new Promise((r) => res.once('finish', r))` after `sendFile` or `pipe`; otherwise the request is answered 500.
- A throw before `proceed()` goes to the route's error handlers. A throw after it is logged on the `http` logger, because the chain has already run.
- Around middlewares nest in chain order: the `proceed()` of the first one includes the second one.

| What happens | `proceed()` |
| --- | --- |
| The response finished, with any status | Resolves `{ reply, error? }`. `reply` is the `CapturedJsonReply` that was sent, after every `onAfter` change, or `null` when the answer was not a JSON reply. It is built on its first read (a second JSON serialization of the body), so an `onAround` that does not read it costs nothing. `error` is the error the chain raised, when the error handlers answered it, or the error of a throwing `onAfter`. |
| The client went away before `proceed()` | Rejects with `RouteClientGone`, `beforeRoute: true`. Nothing after the middleware ran. |
| The client went away after the chain started, before the answer | Rejects with `RouteClientGone`, `beforeRoute: false`. The action may still be running. |

A middleware that only leaves a gone client alone awaits `proceedUnlessGone(proceed)`: it resolves the outcome, or `undefined` instead of a `RouteClientGone`, and throws any other error.

When an error handler turns the error into another one, `error` is the last one. The exception is an error with `crash: true`: once recorded, it is kept.

## Idempotent replays

`@Idempotent` replays a stored reply through `sendReply` as a `ReplayedResponse`: the `onAfter` of the middlewares entered before the idempotency gate run for a replay too. Those are the `'beforePolicy'` and `'outer'` ones applied before it: global and controller ones, and route ones written below `@Idempotent` (decorators apply bottom-up, see [Entered middlewares](14-route-middlewares.md#entered-middlewares)). The inner middlewares and the action do not run, so they see nothing of it. A replay for an authenticated, unrestricted principal on a route with policies is answered earlier, right after the `'beforePolicy'` stage and before the policy gate: only the `'beforePolicy'` middlewares are entered for it, so a middleware that decorates replies belongs in `'beforePolicy'` ([Middlewares on an early replay](26-idempotency.md#middlewares-on-an-early-replay)).

On a replay `ctx.response.data` is the stored JSON body, which those outer hooks already shaped on the first answer. A hook that changes data checks `ctx.response instanceof ReplayedResponse` and leaves a replay alone; otherwise it applies itself a second time, and the client gets that. The stored bytes are sent unless a hook changed `data`; then the stored `ETag` is dropped. Headers a hook adds are never stored, except `Content-Type`, `Location` and `ETag`, which describe the body: a replay restores the route's own headers only ([Idempotency](26-idempotency.md#headers-of-a-replay)).

## State between stages

State is shared, never copied. Every hook, the action and the error handlers see the same `req`, `res` and `req.storage` objects for the whole request.

- Typed per-request state goes on `req.storage` (`IActionLocalStoregeContext`, extended by declaration merging). `ctx.storage` and `invocation.storage` are the same object.
- Untyped per-response state goes on `res.locals`.
- What an around middleware writes before `proceed()` is visible to the later middlewares, the action and the error handlers. After `proceed()` resolves, the middleware sees what they wrote.

Log how every route of a controller answered:

```ts sample
import { randomUUID } from 'node:crypto';
import { Log, Logger } from '@spinajs/log';
import { BaseController, BasePath, Get, IRouteInvocation, IRouteOutcome, Middleware, MiddlewareStage, Ok, RouteClientGone, RouteMiddleware } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    auditId?: string;
  }
}

export class AnswerAudit extends RouteMiddleware {
  public override readonly Stage: MiddlewareStage = 'outer';

  @Logger('audit')
  protected Log!: Log;

  public async onAround({ storage, path }: IRouteInvocation, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    storage.auditId = randomUUID();
    try {
      const { reply, error } = await proceed();
      this.Log.info({ route: path, auditId: storage.auditId, status: reply?.status, failed: error !== undefined }, 'route answered');
    } catch (err) {
      if (!(err instanceof RouteClientGone)) throw err;
      this.Log.warn({ route: path, auditId: storage.auditId, beforeRoute: err.beforeRoute }, 'client went away');
    }
  }
}

@BasePath('reports')
@Middleware(AnswerAudit)
export class ReportsController extends BaseController {
  @Get()
  public daily() {
    return new Ok({ total: 3 });
  }
}
```

## Related

- [Route middlewares](14-route-middlewares.md): the other hooks, and the [stage](14-route-middlewares.md#stage) a middleware runs in.
- [Server middlewares](15-server-middlewares.md): the same hook, around everything after a server middleware, the route included.
- [Idempotency-Key](26-idempotency.md): what is stored of a reply, and what a replay sends.
