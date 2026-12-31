# Timers and signals

## Sleeping

`ctx.sleep('3d', name?)` and `ctx.sleepUntil(date, name?)` journal their wake time on the database clock. Every
replay reads it back, so a sleep wakes once, whatever the replica clocks say.

Durations are whole milliseconds. A fraction in a sleep, a wait `timeout` or a workflow `timeout` is rounded up; a
fraction in a retry `delay` is not supported.

## Markers

`ctx.now()`, `ctx.uuid()` and `ctx.random()` journal their value at the first call and return it on every replay.
`ctx.uuid()` is derived from the instance id and the key, so a run that repeats before the marker committed produces
the same id.

## Signals

`WorkflowService.signal(id, name, payload, { principal?, dedupKey? })` stores a signal. A signal that arrives before
the wait is buffered. `ctx.waitForEvent(name, { timeout? })` consumes the oldest pending signal of that name, or
resolves `undefined` once the timeout passed. Names cannot contain `#` or `*`.

`signal()` answers `{ accepted: true }` when the signal was stored, otherwise `{ accepted: false, reason }`:

| `reason` | When |
| --- | --- |
| `ended` | the instance has finished |
| `duplicate` | the instance already has a signal with this `dedupKey`, also when the pending wait would refuse its signer now |
| `forbidden` | the [permissioned wait](#permissioned-waits) that is pending refused the signer |

A wait that loses a `Promise.race` stays pending and consumes later signals of its name. Do not race a wait whose name
the same run waits for again; loop with a timeout instead:

```ts sample
import type { WorkflowContext } from '@spinajs/workflow';

export async function remind(ctx: WorkflowContext, send: (i: number) => Promise<void>): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    if (await ctx.waitForEvent('approve', { timeout: '1h' })) return true;
    await ctx.step(`remind:${i}`, () => send(i));
  }
  return false;
}
```

## Permissioned waits

`waitForEvent(name, { permission, resource? })` consumes a signal only when the `SignalAuthorizer` allows the
signal's `principal`; a denied signal is marked `rejected` and skipped. The default `DenyAllSignalAuthorizer` rejects
every permissioned signal (fail closed). Mount [`@spinajs/authz-workflow`](../authz-workflow/README.md) to decide with
`@spinajs/authz`: `resource` must be `{ type, id? }`, without it the permission's resource type is checked, and only
an unconditional allow passes, so a role held in one scope does not approve a wait without an `id`. Signals sent
through [`@spinajs/workflow-http`](../workflow-http/README.md) are stamped with the caller.

When a wait of that name is already pending, `signal()` asks the authorizer at once and answers `reason: 'forbidden'`
without storing a refused signal; a signal sent before the wait is reached is stored unchecked. Either way the wait
checks again when it consumes the signal. With `@spinajs/users/workflow` imported, the signer is read again at that
moment, so a user deactivated in between is rejected ([docs](../users/20-signals-checked-as-signer.md)). An authorizer
that throws while the signal is sent decides nothing: the signal is stored.

Send a signal outside your own transaction when you can. Inside one, the authorizer runs while the transaction is
open, so your locks are held for as long as it takes.

Doctor `WF002` warns about a permissioned wait while only `DenyAllSignalAuthorizer` is registered.
