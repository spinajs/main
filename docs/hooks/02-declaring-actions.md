# Declaring actions

A package makes an operation hookable by declaring it in `HookActions` and routing it through `Hooks.run`. Do this for operations whose callers need a rule or a notification: create, delete, change a password.

## How it works

1. You declare the action in `src/hooks.ts` with a module augmentation. This gives `InputOf` and `OutputOf` their types.
2. The action injects `Hooks` and, at its entry point, calls `Hooks.run(action, input, impl, { mutable })`.
3. `Hooks.run` runs the `before` hooks, then `impl` with the merged input, then the `after` hooks (or the `failed` hooks when `impl` throws). See [Writing a hook](01-writing-a-hook.md#how-it-works).
4. The action maps `ActionRefused` and `ActionHookFailed` to its own answer.

## Declaring an action

Each package adds its actions to the `HookActions` interface, in its `src/hooks.ts`:

```ts
declare module '@spinajs/hooks' {
  interface HookActions {
    'orders.create': { input: PlaceInput; output: PlaceOutput };
  }
}
```

- The key is the action name. Use dotted names (`orders.create`, `orders.item.add`) so prefix patterns like `'orders.*'` work.
- `input` is what hooks see. Leave out secrets such as plaintext passwords.
- `output` is what `after` hooks see. When your operation returns more than that, such as a secret shown once, pass the `output` option. A failure result (`status: 'failure'`) is an output, not an error.

## Running an action

```ts
Hooks.run(action, input, impl, { mutable, refusable, output, onRefused })
```

| Argument | Meaning |
| --- | --- |
| `action` | The action name. |
| `input` | A plain object. Hooks get a deep copy; pass the caller's own values. With a matching hook `impl` gets a new plain object too: a class instance would lose its prototype, so its methods and prototype getters. |
| `impl` | `(input) => Promise<output>`. It receives the caller's own values, and the hooks' values for the mutable keys. |
| `opts.mutable` | The input keys a `before` hook may change. `[]` for none. Later `before` hooks see the other keys unchanged. |
| `opts.refusable` | Default `true`. `false`: a refusal or an error in `before` is logged and `impl` runs anyway. Past `hooks.maxDepth` it is logged and runs without its hooks. |
| `opts.output` | `(result) => output`. Makes what `after` hooks see from a result that holds more than they may see. It runs once per `after` hook and not at all without one, so it must have no side effects. The caller gets the result of `impl`. |
| `opts.onRefused` | `(error) => result`. Answers a run that a `before` hook of this action stopped, in place of the error. See [Mapping errors](#mapping-errors). |

### The zero-cost path

`run()` checks the cached match first. With no matching hook it returns `impl(input)` with the same input object and builds no context.

`Hooks.has(action)` is `true` when at least one registered hook matches. Use it to skip work that only hooks need, such as assembling a large input.

## Mapping errors

`run()` can throw two errors of its own. Map both to the action's usual answer, so its callers see the shape they have today.

| Error | Meaning | Fields |
| --- | --- | --- |
| `ActionRefused` | A `before` hook called `ctx.refuse`. | `action`, `code`, `message` |
| `ActionHookFailed` | A `before` hook threw something else, timed out, or the run passed `hooks.maxDepth`. | `action`, `code` (always `hook_error`), `hook` (class name; for `'depth'`, the first matching hook), `reason`: `'error'`, `'timeout'` or `'depth'` |

Pass `onRefused` to handle both in one place: record the refusal, then return your answer or throw the error on.

```ts
await this.Hooks.run('orders.create', input, (merged) => this.insert(merged), {
  mutable: ['note'],
  onRefused: async (error) => {
    await this.audit(error instanceof ActionRefused ? `hook:${error.code}` : 'hook_error');
    throw error;
  },
});
```

- `onRefused` is called only for this action's own `before` hooks. An error of `impl`, the refusal of an action that `impl` runs included, passes it by. It is never called with `refusable: false`.
- With a `catch` around `run()` instead, compare `e.action` with your own action's name when `impl` runs other actions: a refusal of a nested action passes through the same `catch`.
- Unmapped, both answer 500 when they reach `@spinajs/http`, which has no response for either class; outside production the problem body holds the `code`.
- Map a refusal to a failure the caller already handles.
- Where the action answers the same for every account (a reset request, say), answer the same when refused. Only the audit tells.
- Audit the real reason: `hook:<code>` for a refusal, `hook_error` for `ActionHookFailed`.
- An error thrown by `impl` is not mapped: the `failed` hooks see it and it is rethrown unchanged.

## Security invariants

A hook can narrow an action, never widen it.

- Run the action's own security checks **before** `Hooks.run`.
- Run again, inside the action's own `impl`, on the values a hook changed, the checks that guard each mutable key.
- Declare in `mutable` only the keys you check again.
- Revocations that follow from a security event (a ban, a deactivation, a delete, a password expiry revoking sessions, a back-channel logout, a token self-revocation) are not refusable. Pass `refusable: false` for an action that must complete.

## Example: a hookable action

```ts sample
import { Autoinject } from '@spinajs/di';
import { ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';

declare module '@spinajs/hooks' {
  interface HookActions {
    'orders.create': {
      input: { customerId: string; total: number; note?: string };
      output: { id: string };
    };
  }
}

export type PlaceResult =
  | { status: 'placed'; id: string }
  | { status: 'refused'; code: string }
  | { status: 'unavailable' };

export class OrderService {
  @Autoinject(Hooks)
  protected Hooks: Hooks;

  public async place(input: { customerId: string; total: number; note?: string }): Promise<PlaceResult> {
    this.assertTotal(input.total);

    try {
      const out = await this.Hooks.run('orders.create', input, (merged) => this.insert(merged), {
        mutable: ['note'],
      });
      return { status: 'placed', id: out.id };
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

  protected assertTotal(total: number): void {
    if (!(total > 0)) {
      throw new Error('total must be positive');
    }
  }

  protected async insert(input: { customerId: string; total: number; note?: string }): Promise<{ id: string }> {
    return { id: `${input.customerId}-${Date.now()}` };
  }
}
```

Only `note` is mutable, so the `total` check before the hooks still holds afterwards. Had `total` been mutable, `insert` would call `assertTotal` again.

## Important behaviour

- Hooks get deep copies of plain data, frozen except under a mutable key, so a write in place never reaches the action or its caller. Freeze the value of a mutable key all the way down when hooks may only replace it: it is passed as it is, and a write in place throws. Frozen at the top only, it is passed as it is too, and a write into its nested data reaches the action. A class instance inside the input or output is passed as it is and can be changed by reference: pass plain data where that matters.
- `impl` gets the value a hook left under a mutable key. Copy it when `impl` reads it again after an `await`: a hook that kept a reference can still write to it.
- A run started by an action's own `impl` adds no level: it runs at that action's depth (`1` for a top-level action). `hooks.maxDepth` limits only runs started from inside a hook.
- Hook types are read when `Hooks` is first resolved and instances resolve on the first matching run, bounded by `hooks.timeoutMs`. A hook whose `actions` or `order` is invalid makes that resolve reject.
- `Hooks` is an `AsyncService`. Inject it with `@Autoinject(Hooks)` and resolve the service that holds it with `await`, so that an invalid hook fails the boot and not the first request.
- A hook that runs another action raises `depth`. The runner enforces `hooks.maxDepth`, so the action needs no loop guard.
- Hook failures are logged with the hook class, the action and the error class, never the input.

## Best practices

- Put the `declare module` block in the package's `src/hooks.ts` and export the input and output types, so hook authors can import them.
- Call `Hooks.run` once per action, around the whole operation.
- Document the action name, its mutable keys, whether it is refusable and the refused answer, so hook authors know the contract.

## Related

- [Writing a hook](01-writing-a-hook.md): the contract hook authors implement.
- [Hook configuration](01-writing-a-hook.md#configuration): `hooks.timeoutMs` and `hooks.maxDepth`.
- [`@spinajs/di`](../di/README.md): `@Autoinject` for the `Hooks` service.
