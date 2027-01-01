# `@spinajs/hooks`

Action hooks for SpinaJS: your code runs before, after or on failure of a named action, such as a sign-in. A before hook can change the inputs the action declares mutable, or refuse the action; after and failed hooks observe the result or the error.

## Install

```sh
npm install @spinajs/hooks
```

## Features

| Feature | What it does |
| --- | --- |
| [Writing a hook](01-writing-a-hook.md) | Write a rule for an action: refuse it, change its input, or react to its result |
| [Declaring actions](02-declaring-actions.md) | Make an operation of your own package hookable, and keep its security checks |
| [Recipes](recipes/README.md) | Step-by-step guides, from rules on package actions to metrics and tests |

## Quick start

```ts sample
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';

declare module '@spinajs/hooks' {
  interface HookActions {
    'orders.place': { input: { customerId: string; total: number }; output: { id: string } };
  }
}

@Injectable(ActionHook)
export class OrderLimitHook extends ActionHook<'orders.place'> {
  public readonly actions = ['orders.place'] as const;

  public before(ctx: BeforeContext<'orders.place'>): void {
    if (ctx.input.total > 10_000) {
      ctx.refuse('order.over_limit');
    }
  }
}
```

## Not in this package

It does not intercept methods: hooks run only where an action calls `Hooks.run`. It is not an audit stream, and a hook never widens an action: it cannot grant access, skip an invariant, or change an input the action did not declare mutable. It ships no actions: each package declares its own.

## Related packages

- [`@spinajs/di`](../di/README.md): resolves hooks and the `Hooks` service.
- [`@spinajs/configuration`](../configuration/README.md): supplies `hooks.timeoutMs` and `hooks.maxDepth`.
- [`@spinajs/exceptions`](../exceptions/README.md): base class of `ActionRefused` and `ActionHookFailed`.
- [`@spinajs/log-common`](../log-common/README.md): the `hooks` log that receives hook failures.
