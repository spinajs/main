# Test hooks and hookable actions

Test a hook against a real `Hooks` runner, and test how your service answers a refusal, without writing throwaway hook classes. Build a child container with its own `DefaultHooks`, register the hooks for the test in it, and use the kit from `@spinajs/hooks/testing`.

## When to use

- You wrote an `ActionHook` and want to prove what it refuses and what it changes.
- Your service runs an action and you want to test its answer to `ActionRefused`, or that only its mutable keys can change.
- You want to see which phases ran, in which order, with which input and output.

## What you need

- Packages: `@spinajs/hooks`, `@spinajs/di`, `@spinajs/configuration`
- A resolved `Configuration` in the root container, as in any test that resolves SpinaJS services: `DefaultHooks` reads `hooks.timeoutMs` and `hooks.maxDepth` through it and falls back to the defaults when the keys are missing.
- Any test runner. The sample calls `node:assert`; move `scopeWith` and `dispose()` into your runner's `beforeEach` and `afterEach`.

## Steps

1. Create a child container and register `DefaultHooks` as `Hooks` in it, so the test gets its own runner.
2. Register the hooks for the test in the same child: a ready instance with `scope.register(() => hook).as(ActionHook)`, or a class with `scope.register(MyHook).as(ActionHook)`.
3. Resolve `Hooks` from the child. Hook types are read at this point, so register every hook first.
4. Resolve the service under test from the child and call it.
5. Assert on its result and on `RecordingActionHook.calls`, then dispose the child.

```ts sample
import assert from 'node:assert';
import { Autoinject, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ActionHook, ActionRefused, DefaultHooks, Hooks } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';
import { RecordingActionHook, mutatingHook, refusingHook } from '@spinajs/hooks/testing';

interface TicketInput {
  title: string;
  priority: 'low' | 'high';
  queue: string;
}

declare module '@spinajs/hooks' {
  interface HookActions {
    'helpdesk.ticket.open': { input: TicketInput; output: { id: string; priority: string } };
  }
}

class TicketService {
  @Autoinject(Hooks)
  protected Hooks: Hooks;

  public async open(input: TicketInput): Promise<{ id: string; priority: string } | { refused: string }> {
    try {
      return await this.Hooks.run('helpdesk.ticket.open', input, async (t) => ({ id: `${t.queue}-1`, priority: t.priority }), { mutable: ['priority'] });
    } catch (e) {
      if (e instanceof ActionRefused) {
        return { refused: e.code };
      }
      throw e;
    }
  }
}

class EscalateOutageTickets extends ActionHook<'helpdesk.ticket.open'> {
  public readonly actions = ['helpdesk.ticket.open'] as const;

  public before(ctx: BeforeContext<'helpdesk.ticket.open'>): void {
    if (/outage/i.test(ctx.input.title)) {
      ctx.input.priority = 'high';
    }
  }
}

async function scopeWith(...hooks: ActionHook[]) {
  const scope = DI.child();
  scope.register(DefaultHooks).as(Hooks);
  for (const hook of hooks) {
    scope.register(() => hook).as(ActionHook);
  }
  await scope.resolve(Hooks);
  return scope;
}

async function testEscalatesOutages() {
  const recorder = new RecordingActionHook(['helpdesk.*'], { order: 10 });
  const scope = await scopeWith(new EscalateOutageTickets(), recorder);
  try {
    const tickets = await scope.resolve(TicketService);
    const result = await tickets.open({ title: 'Outage in eu-west', priority: 'low', queue: 'support' });

    assert.deepStrictEqual(result, { id: 'support-1', priority: 'high' });
    assert.deepStrictEqual(
      recorder.calls.map((c) => c.phase),
      ['before', 'after'],
    );
    assert.strictEqual((recorder.calls[0].input as TicketInput).priority, 'high');
  } finally {
    await scope.dispose();
  }
}

async function testAnswersARefusal() {
  const scope = await scopeWith(refusingHook('helpdesk.*', 'helpdesk.queue_frozen'));
  try {
    const tickets = await scope.resolve(TicketService);
    assert.deepStrictEqual(await tickets.open({ title: 'Printer', priority: 'low', queue: 'support' }), { refused: 'helpdesk.queue_frozen' });
  } finally {
    await scope.dispose();
  }
}

async function testOnlyMutableKeysReachTheAction() {
  const scope = await scopeWith(mutatingHook('helpdesk.ticket.open', { priority: 'high', queue: 'vip' }));
  try {
    const tickets = await scope.resolve(TicketService);
    assert.deepStrictEqual(await tickets.open({ title: 'Printer', priority: 'low', queue: 'support' }), { id: 'support-1', priority: 'high' });
  } finally {
    await scope.dispose();
  }
}

async function main() {
  await DI.resolve(Configuration);
  await testEscalatesOutages();
  await testAnswersARefusal();
  await testOnlyMutableKeysReachTheAction();
  console.log('ok');
}

void main();
```

## How it works

- `DefaultHooks` collects hook types with `Array.chainOf(ActionHook)` from the container that built it: the root's hooks first, then the child's. The child's runner therefore sees your test hooks and nothing leaks into the root.
- A factory registration (`() => hook`) is called when `Hooks` resolves, so the instance you pass is the one that runs and the one you assert on.
- `RecordingActionHook` records each phase with `phase`, `action`, `input`, and `output` or `error`. Its `before` records a copy of `ctx.input`, so with `order: 10` it shows the input after the hooks with a lower `order` changed it.
- `mutatingHook` assigns its patch to `ctx.input`; the runner keeps only the keys the action declares mutable. `queue: 'vip'` is dropped and logged as a warning on the `hooks` log.

The kit is described in [Writing a hook](../01-writing-a-hook.md#testing-kit).

## Variations

- **A hook with injected services.** Register the class, not an instance: `scope.register(MyHook).as(ActionHook)`. The child resolves it on the first matching run, with the child's registrations for its dependencies.
- **Test the hook alone.** Call `hooks.run(action, input, impl, { mutable })` on the resolved runner with a stub `impl`, and assert on what the stub received.
- **Test a failure path.** Let the stub `impl` throw; `RecordingActionHook.calls` then ends with a `'failed'` entry that holds the error, and `run()` rejects with the same error.
- **Refuse only some actions.** `refusingHook(pattern, code, { order })` takes an exact name or a prefix pattern; a low `order` makes it refuse before your other hooks run.

## Pitfalls

- **Hooks decorated with `@Injectable(ActionHook)` live in the root.** Importing their module registers them for every test runner, including the child's. Leave test-only hooks undecorated and register them in the child.
- **Register before you resolve.** A hook registered after `scope.resolve(Hooks)` is never used by that runner.
- **Resolve the service from the child.** A service resolved from the root gets the root's `Hooks` and none of the test hooks.
- **Refusal codes are checked.** A code that does not match `/^[a-z0-9][a-z0-9_.-]{0,58}$/` makes the run throw `ActionHookFailed` with reason `'error'`, not `ActionRefused`.

## See also

- [Writing a hook](../01-writing-a-hook.md#testing-kit)
- [Child containers](../../di/05-child-containers.md)
- [Make your own operation hookable](02-make-an-operation-hookable.md)
