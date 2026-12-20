# Timers and signals

## Sleeping

`ctx.sleep('3d', name?)` and `ctx.sleepUntil(date, name?)` journal their wake time on the database clock. Every
replay reads it back, so a sleep wakes once, whatever the replica clocks say.

## Markers

`ctx.now()`, `ctx.uuid()` and `ctx.random()` journal their value at the first call and return it on every replay.
`ctx.uuid()` is derived from the instance id and the key, so a run that repeats before the marker committed produces
the same id.

## Signals

`WorkflowService.signal(id, name, payload, { principal?, dedupKey? })` stores a signal. A signal that arrives before
the wait is buffered. `ctx.waitForEvent(name, { timeout? })` consumes the oldest pending signal of that name, or
resolves `undefined` once the timeout passed. A second signal with the same `dedupKey` is not stored. A signal to an
ended instance answers `{ accepted: false }`. Names cannot contain `#` or `*`.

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
through [`@spinajs/workflow-http`](../workflow-http/README.md) are stamped with the caller. The check runs when the
wait consumes the signal, not when the signal is sent. With `@spinajs/users/workflow` imported, the signer is read
again at that moment, so a user deactivated in between is rejected
([docs](../users/20-signals-checked-as-signer.md)). Doctor `WF002` warns about a permissioned wait while only
`DenyAllSignalAuthorizer` is registered.
