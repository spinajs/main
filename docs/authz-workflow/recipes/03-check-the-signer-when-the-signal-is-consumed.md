# Check the signer again when the signal is consumed

A signal can sit in the table for days before the wait consumes it, and a lot can change in that time: the user who signed may be banned, deactivated or have moved department. By default `@spinajs/authz-workflow` builds the principal from the stamp alone. Plug in a `SignalPrincipalFactory` that reads the signer again, so the check sees the user as they are at that moment.

## When to use

- Approvals that may wait long enough for the signer to leave or lose their account.
- Grants that depend on principal attributes (department, clearance) that change over time.
- You see the warning `signals are authorized from their principal stamp alone` in the log.

## What you need

- Packages: `@spinajs/authz-workflow`, `@spinajs/authz`, `@spinajs/di`; `@spinajs/users` if your users live there.
- A permissioned wait ([Let only a role approve a workflow step](01-let-only-a-role-approve-a-step.md)). Waits without a `permission` never ask the factory.

## Steps

### With `@spinajs/users`

1. Install `@spinajs/authz-workflow` next to `@spinajs/users`.
2. Import the subpath once in the application entry, before the configuration resolves. It registers `UserSignalPrincipalFactory`, which reads the user again: unknown, soft-deleted, inactive or banned users become `UNATTENDED`, and active ones get their current attributes.

```ts
import '@spinajs/users/workflow';
```

The details are in [Signals are checked as their signer](../../users/20-signals-checked-as-signer.md).

### With your own user store

1. Extend `SignalPrincipalFactory` and implement `principalOf(ref)`. It receives the parsed stamp, `{ type, id }`.
2. Return `UNATTENDED` for a signer who can no longer act. Throw only when the lookup itself failed: the signal then stays pending and the next activation asks again.
3. Hand the stamps you do not own, such as `system`, to `StampedSignalPrincipalFactory`, so a `system` stamp still becomes `SYSTEM`.
4. Register the class under `SignalPrincipalFactory` before the first wait consumes a signal.

```ts sample
import { DI } from '@spinajs/di';
import { UNATTENDED } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import type { PrincipalRef } from '@spinajs/principal';
import { SignalPrincipalFactory, StampedSignalPrincipalFactory } from '@spinajs/authz-workflow';

interface Employee {
  id: string;
  active: boolean;
  department: string;
  costCenters: string[];
}

// stands for the application's own lookup; it throws when the HR system cannot be reached
declare function findEmployee(id: string): Promise<Employee | undefined>;

class EmployeeSignalPrincipals extends SignalPrincipalFactory {
  private readonly others = new StampedSignalPrincipalFactory({ warn: false });

  async principalOf(ref: PrincipalRef): Promise<Principal> {
    if (ref.type !== 'user') return this.others.principalOf(ref);

    const employee = await findEmployee(ref.id);
    if (!employee?.active) return UNATTENDED;

    return {
      type: 'user',
      id: employee.id,
      authenticated: true,
      source: 'workflow',
      attributes: { department: employee.department, costCenters: employee.costCenters },
    };
  }
}

DI.register(EmployeeSignalPrincipals).as(SignalPrincipalFactory);
```

## How it works

1. `AuthzSignalAuthorizer` parses the signal's stamp and calls `SignalPrincipalFactory.principalOf()` each time a permissioned wait looks at the signal. `signal()` asks it as well when the wait is already pending, so the signer is read when the signal is sent and read again when it is consumed. The check at consumption is the one that counts.
2. The principal it returns is checked against the wait's permission and resource in the domain `authz.workflow.domain`.
3. `UNATTENDED` is nobody: unless a model grants it something, the check denies. At consumption the signal is marked `rejected` and the wait keeps waiting; at send time the sender gets `reason: 'forbidden'` and the signal is not stored.
4. A throw from the factory decides nothing. At send time the signal is stored; at consumption the engine keeps it pending and asks again on the next activation.

`StampedSignalPrincipalFactory`, the default, maps `system` to `SYSTEM`, `unattended` to `UNATTENDED`, and builds any other stamp as an authenticated principal (an `anonymous` stamp as an unauthenticated one) with no attributes. It warns once that it trusts the stamp.

## Variations

- **Add a rule on top of `@spinajs/users`**: extend `UserSignalPrincipalFactory` and return `UNATTENDED` for, say, users under a compliance hold. The example is in [Signals are checked as their signer](../../users/20-signals-checked-as-signer.md#custom-signal-factory-refuse-users-under-a-compliance-hold).
- **Trust the stamp on purpose**: when signals are consumed within seconds, keep the default and set `authz.workflow.stampedPrincipalWarning: false` to drop the warning.

```json
{
  "authz": {
    "workflow": {
      "domain": "root",
      "stampedPrincipalWarning": false
    }
  }
}
```

## Pitfalls

- **Returning `UNATTENDED` for `system` stamps** rejects every automation signal. Delegate stamps you do not handle, as the sample does.
- **Throwing for an unknown user** keeps the signal pending and re-runs the lookup on every activation until the wait times out. An unknown or inactive user is an answer: return `UNATTENDED`.
- **Attributes are only what you put in.** A condition on an attribute the factory does not set fails closed.
- **A copy of `SYSTEM` or `UNATTENDED` is not the singleton.** Return the imported constants; the engine recognises them by identity.

## See also

- [`@spinajs/authz-workflow`](../README.md)
- [Signals are checked as their signer](../../users/20-signals-checked-as-signer.md) in users
- [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md): `SYSTEM` and `UNATTENDED`
- [Let only a role approve a workflow step](01-let-only-a-role-approve-a-step.md)
