# @spinajs/authz-workflow

`AuthzSignalAuthorizer` replaces `DenyAllSignalAuthorizer`. A `waitForEvent(name, { permission, resource })`
consumes a signal only when `@spinajs/authz` allows the principal the signal was stamped with.

- Only an unconditional allow passes, on a resource with or without an `id`. A conditional allow (a role held in one
  scope, a grant limited to owned rows) is denied, because no row is loaded to settle it.
- Everything else is rejected without a check: a signal without a principal or with one that is not `type:id`, and
  every signal of a wait whose permission is not `resource:action` or whose resource is not `{ type, id? }` (the
  authorizer logs a warning for such a wait).
- `signal()` checks the signer at once when a permissioned wait of that name is pending and answers
  `{ accepted: false, reason: 'forbidden' }` (HTTP 403); the wait checks again when it consumes the signal.
- `authz.workflow.domain` (default `root`) names the deciding domain.
- `WorkflowService.signal(id, name, payload, { principal })` stores the principal its caller names, and a `system:…`
  stamp is checked as the system principal. `@spinajs/workflow-http` never writes one; code that calls `signal()`
  itself decides who signs.
- By default the stamp is trusted as written: `StampedSignalPrincipalFactory` rebuilds the principal from `type:id`
  alone and warns once (`authz.workflow.stampedPrincipalWarning`). It cannot know that a user was deactivated after
  signing.
- **With `@spinajs/users`**, add `import '@spinajs/users/workflow';` to the application entry. Its
  `UserSignalPrincipalFactory` reads the user again when the wait consumes the signal: a signer who is unknown, soft
  deleted, inactive or banned by then is rejected, and an active one is checked with the attributes the user has
  now. See [Signals are checked as their signer](../users/20-signals-checked-as-signer.md).
- Without `@spinajs/users`, register your own `SignalPrincipalFactory` that loads the signer again:

```ts sample
import { DI } from '@spinajs/di';
import { UNATTENDED } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import type { PrincipalRef } from '@spinajs/principal';
import { SignalPrincipalFactory } from '@spinajs/authz-workflow';

interface Account {
  id: string;
  active: boolean;
  department: string;
}

// stands for the application's own lookup
declare function findAccount(id: string): Promise<Account | undefined>;

class ReloadingPrincipals extends SignalPrincipalFactory {
  async principalOf(ref: PrincipalRef): Promise<Principal> {
    const account = ref.type === 'user' ? await findAccount(ref.id) : undefined;
    // UNATTENDED is nobody: unless a model grants it something, the signal of a signer who is gone or deactivated is rejected
    if (!account?.active) return UNATTENDED;
    return { type: 'user', id: account.id, authenticated: true, source: 'workflow', attributes: { department: account.department } };
  }
}

DI.register(ReloadingPrincipals).as(SignalPrincipalFactory);
```

An authorizer that throws decides nothing: the signal is stored or stays pending, and the next activation asks again.

## Recipes

Task-first guides: approvals by role, four-eyes approvals and checking the signer again. See [authz-workflow recipes](recipes/README.md).
