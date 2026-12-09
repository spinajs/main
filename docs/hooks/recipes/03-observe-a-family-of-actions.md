# Time and alert on a whole family of actions

Measure every shipping action, count its failures and report them, from one hook that matches a prefix pattern. The hook carries a start time from `before` to `after` and `failed` in `ctx.bag`, and its `order` makes it wrap every other hook on those actions.

## When to use

- Duration and failure metrics per action, without touching each service.
- Alerting when an operation throws: a carrier API down, a database error.
- Tracing or debugging which actions run, in which order, in a deployment.

## What you need

- Packages: `@spinajs/hooks`, `@spinajs/di`
- Actions declared by your code or a package; this recipe declares two `shipping.*` actions so the sample stands alone.
- Optional: `hooks.timeoutMs` in your configuration, when a hook may need more than the default 5000 ms.

## Steps

1. Type the hook for the family: `` Extract<ActionName, `shipping.${string}`> `` is the union of every declared `shipping.*` action.
2. Set `actions = ['shipping.*']`. It matches `shipping.label.buy` and `shipping.label.void`, not `shippingx.rate`.
3. Set a low `order`. `before` hooks run in ascending `order` and `after` and `failed` hooks in descending `order`, so the lowest number starts first and ends last.
4. Store the start time in `ctx.bag` in `before`; read it in `after` and `failed`.
5. Inject the services the hook reports to with `@Autoinject`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionName, AfterContext, BeforeContext, FailedContext } from '@spinajs/hooks';

declare module '@spinajs/hooks' {
  interface HookActions {
    'shipping.label.buy': { input: { orderId: string; carrier: string }; output: { trackingNo: string } };
    'shipping.label.void': { input: { trackingNo: string }; output: void };
  }
}

type ShippingAction = Extract<ActionName, `shipping.${string}`>;

export class Metrics {
  public timing(name: string, ms: number, tags: Record<string, string>): void {
    console.log(`${name} ${ms} ms`, tags);
  }

  public increment(name: string, tags: Record<string, string>): void {
    console.log(`${name} +1`, tags);
  }
}

@Injectable(ActionHook)
export class ShippingActionMetrics extends ActionHook<ShippingAction> {
  public readonly actions = ['shipping.*'] as const;

  public readonly order = -100;

  @Autoinject(Metrics)
  protected Metrics: Metrics;

  public before(ctx: BeforeContext<ShippingAction>): void {
    ctx.bag.set('startedAt', performance.now());
  }

  public after(ctx: AfterContext<ShippingAction>): void {
    this.Metrics.timing('action.duration', this.elapsed(ctx), { action: ctx.action, outcome: 'ok' });
  }

  public failed(ctx: FailedContext<ShippingAction>): void {
    const error = ctx.error instanceof Error ? ctx.error.constructor.name : typeof ctx.error;
    this.Metrics.timing('action.duration', this.elapsed(ctx), { action: ctx.action, outcome: 'failed' });
    this.Metrics.increment('action.failed', { action: ctx.action, error });
  }

  private elapsed(ctx: AfterContext<ShippingAction> | FailedContext<ShippingAction>): number {
    const startedAt = ctx.bag.get('startedAt') as number | undefined;
    return startedAt === undefined ? 0 : Math.round(performance.now() - startedAt);
  }
}
```

A `shipping.label.buy` run whose carrier call throws `CarrierUnavailable` reports:

```text
action.duration 812 ms { action: 'shipping.label.buy', outcome: 'failed' }
action.failed +1 { action: 'shipping.label.buy', error: 'CarrierUnavailable' }
```

The caller still gets `CarrierUnavailable`: a `failed` hook observes the error and never replaces it.

## How it works

- `'shipping.*'` matches every action whose name starts with `shipping.`. The match list is computed once per action name and cached.
- `ctx.bag` is one `Map` per run, shared by the `before`, `after` and `failed` calls of that run and dropped with it.
- `failed` runs only when the action's `impl` throws. A result such as `{ status: 'failure' }` is an output and reaches `after`.
- A refused run reaches neither `after` nor `failed`: the refusal stops it before `impl`.
- Every hook call is bounded by `hooks.timeoutMs`. An `after` or `failed` hook that throws or times out is logged on the `hooks` log by class name and never changes the action's result.

See [Writing a hook](../01-writing-a-hook.md) for order, `bag`, errors and timeouts.

## Variations

- **Every action.** `actions = ['*'] as const` with `ActionHook` (no type argument) observes every action of every package. Keep such a hook cheap: it is considered for every run.
- **Observe only.** Drop `before` and keep `after` and `failed`. The hook is then resolved only when one of those phases reaches it, so a refused run never builds it.
- **Give hooks more time.** Raise the bound for every hook call in configuration:

  ```ts
  export default {
    hooks: {
      timeoutMs: 10000,
    },
  };
  ```

  Allowed values are 1 to 60000. An unknown key under `hooks` fails configuration validation.

## Pitfalls

- **Do not log the input or the error message.** An input can hold personal data and an error message can quote it. Report the action name and the error class, as the runner does.
- **A timed-out hook keeps running.** The runner abandons it, it does not cancel it. Put slow reporting behind a queue or a fire-and-forget call with its own timeout.
- **Equal `order` keeps registration order.** When two hooks must nest in a fixed way, give them different `order` values instead of relying on import order.

## See also

- [Writing a hook](../01-writing-a-hook.md#shared-state-bag)
- [Hook configuration](../01-writing-a-hook.md#configuration)
- [Make your own operation hookable](02-make-an-operation-hookable.md)
