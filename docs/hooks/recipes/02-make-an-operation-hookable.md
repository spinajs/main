# Make your own operation hookable

Let other modules add rules to an operation of yours without changing its code: declare it as an action, route it through `Hooks.run`, and decide which inputs a hook may change. Your service keeps its own checks and its own answer to callers; hooks can only narrow what it does.

## When to use

- A module or package of yours exposes an operation (issue an API key, book a shipment) that deployments need to restrict differently.
- You want one place where product rules plug in, instead of `if (tenant === ...)` branches in the service.
- A security operation must always complete, but other code still needs to observe it.

## What you need

- Packages: `@spinajs/hooks`, `@spinajs/di`
- The `Hooks` service, injected with `@Autoinject(Hooks)`. `DefaultHooks` is registered on import of `@spinajs/hooks`.

## Steps

1. Declare each action by augmenting `HookActions`: the action name, the input hooks see and the output `after` hooks see. Use dotted names, so prefix patterns such as `'apikeys.*'` work.
2. Run your own checks on the caller's input before `Hooks.run`.
3. Call `this.Hooks.run(action, input, impl, { mutable })`. `impl` receives the merged input: the original input with only the `mutable` keys taken from the hooks.
4. Inside `impl`, check again the values a hook may have changed. Here a hook may remove scopes and shorten the lifetime, never add or extend.
5. Map `ActionRefused` and `ActionHookFailed` to the answer your callers already handle.
6. Pass `refusable: false` for an operation that must complete, such as a revocation.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook, ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';

export interface ApiKeyIssueInput {
  ownerId: string;
  plan: 'trial' | 'pro';
  scopes: string[];
  ttlDays: number;
}

export interface ApiKeyRevokeInput {
  keyId: string;
  reason: 'compromised' | 'owner_request';
}

declare module '@spinajs/hooks' {
  interface HookActions {
    'apikeys.issue': { input: ApiKeyIssueInput; output: { keyId: string } };
    'apikeys.revoke': { input: ApiKeyRevokeInput; output: void };
  }
}

export type IssueResult = { status: 'issued'; keyId: string } | { status: 'refused'; code: string } | { status: 'unavailable' };

const GRANTABLE = new Set(['read', 'write', 'admin']);

export class ApiKeyService {
  @Autoinject(Hooks)
  protected Hooks: Hooks;

  public async issue(input: ApiKeyIssueInput): Promise<IssueResult> {
    if (!input.scopes.every((s) => GRANTABLE.has(s)) || !(input.ttlDays > 0)) {
      throw new Error('invalid key request');
    }

    try {
      const out = await this.Hooks.run(
        'apikeys.issue',
        input,
        async (merged) => {
          this.assertNarrowed(input, merged);
          return this.store(merged);
        },
        { mutable: ['scopes', 'ttlDays'] },
      );
      return { status: 'issued', keyId: out.keyId };
    } catch (e) {
      if (e instanceof ActionRefused) {
        return { status: 'refused', code: e.code };
      }
      if (e instanceof ActionHookFailed) {
        return { status: 'unavailable' };
      }
      throw e;
    }
  }

  public async revoke(input: ApiKeyRevokeInput): Promise<void> {
    await this.Hooks.run('apikeys.revoke', input, (merged) => this.remove(merged.keyId), { mutable: [], refusable: false });
  }

  protected assertNarrowed(requested: ApiKeyIssueInput, merged: ApiKeyIssueInput): void {
    if (!merged.scopes.every((s) => requested.scopes.includes(s)) || !(merged.ttlDays > 0 && merged.ttlDays <= requested.ttlDays)) {
      throw new Error('a hook widened the key request');
    }
  }

  protected async store(input: ApiKeyIssueInput): Promise<{ keyId: string }> {
    return { keyId: `${input.ownerId}-${input.scopes.join('+')}-${input.ttlDays}d` };
  }

  protected async remove(keyId: string): Promise<void> {
    console.log(`revoked ${keyId}`);
  }
}

@Injectable(ActionHook)
export class TrialKeyLimits extends ActionHook<'apikeys.issue'> {
  public readonly actions = ['apikeys.issue'] as const;

  public before(ctx: BeforeContext<'apikeys.issue'>): void {
    if (ctx.input.plan !== 'trial') {
      return;
    }
    if (ctx.input.scopes.includes('admin')) {
      ctx.refuse('apikeys.trial_admin');
    }
    ctx.input.scopes = ctx.input.scopes.filter((s) => s !== 'write');
    ctx.input.ttlDays = Math.min(ctx.input.ttlDays, 7);
  }
}
```

With `TrialKeyLimits` registered:

| Request | Result |
| --- | --- |
| `pro`, `['read', 'write']`, 90 days | `{ status: 'issued' }`, `read+write`, 90 days |
| `trial`, `['read', 'write']`, 30 days | `{ status: 'issued' }`, `read` only, 7 days |
| `trial`, `['admin']` | `{ status: 'refused', code: 'apikeys.trial_admin' }`; `store` never runs |
| A hook throws or times out | `{ status: 'unavailable' }` |

```mermaid
sequenceDiagram
  participant Caller
  participant Service as ApiKeyService
  participant Hooks
  participant Before as before hooks
  participant Impl as impl
  Caller->>Service: issue(input)
  Service->>Service: own checks
  Service->>Hooks: run('apikeys.issue', input, impl, opts)
  Hooks->>Before: ctx with a copy of input
  Before-->>Hooks: changed ctx.input or refuse
  Hooks->>Impl: original input plus the mutable keys
  Impl->>Impl: assertNarrowed, then store
  Impl-->>Hooks: output
  Hooks-->>Service: output after the after hooks
  Service-->>Caller: IssueResult
```

## How it works

- `run()` looks up the hooks that match the action, cached per action name. With none, it returns `impl(input)` at once with the same object and builds no context.
- `before` hooks get a deep copy of the input, frozen except for the mutable keys. After each one the runner puts back the keys that are not mutable, so the next hook sees what your `impl` will see.
- `impl` gets your own `input` with the mutable keys taken from `ctx.input`. A hook that sets `ownerId` or `plan` changes nothing.
- `ActionRefused` comes from `ctx.refuse`. `ActionHookFailed` carries the `code` `hook_error`, `hook` (the class name) and `reason`: `'error'`, `'timeout'` or `'depth'`. An error thrown by `impl` is not wrapped: the `failed` hooks see it and it is rethrown.
- With `refusable: false`, a refusal or an error in a `before` hook is logged on the `hooks` log and `impl` runs anyway.

See [Declaring actions](../02-declaring-actions.md) for the full contract and the security invariants.

## Variations

- **Skip work only hooks need.** `this.Hooks.has('apikeys.issue')` is `true` when at least one registered hook matches. Use it before assembling an expensive input, for example the owner's key count.
- **Publish the contract.** Put the `declare module` block in your package's `src/hooks.ts` and export the input and output types, so hook authors can import them. Document the action name, its mutable keys, whether it is refusable and what a refusal answers.
- **Nested actions.** An action your `impl` starts runs at the same depth; an action a hook starts runs one level deeper, bounded by `hooks.maxDepth` (default `8`). Past it, a refusable run throws `ActionHookFailed` with reason `'depth'`.

## Pitfalls

- **A class instance is shared.** Hooks get copies of plain data, but a class instance inside the input, such as an ORM model, is passed as it is, and a hook can change it. Pass plain data, and re-check inside `impl`.
- **Do not let a hook widen the operation.** Declare in `mutable` only keys you check again inside `impl`, and run your access checks before `Hooks.run`.
- **Call `run` once per operation, around all of it.** Two runs for one operation make hooks fire twice and split `ctx.bag` between them.
- **Keep secrets out of the input.** Every hook sees the input, so leave out plaintext passwords and key material. The runner never logs the input, but a hook may.

## See also

- [Declaring actions](../02-declaring-actions.md)
- [Writing a hook](../01-writing-a-hook.md#errors-and-timeouts)
- [Add a rule to an action a package already runs](01-add-a-rule-to-a-package-action.md)
- [Test hooks and hookable actions](04-test-hooks.md)
