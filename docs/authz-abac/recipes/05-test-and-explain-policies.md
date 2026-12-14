# Test policies and explain their decisions

A policy is code: it can grant too much or deny the wrong people. Run your policies in a test against the real engine, with a fake RBAC model and policies in memory, and read `explain()` to see which policy decided. The same trace answers "why was I denied?" in production.

## When to use

- You add or change a policy and want a test that pins its effect.
- A check denies and the reason code alone does not say which policy did it.
- A test must change policies between two checks, as an admin would at run time.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-abac`, `@spinajs/authz-testing` (dev dependency)
- Your test runner. The sample is a plain async function; call it from a test.

## Steps

1. Install the test host. It replaces `Configuration` with an in-memory one, so the test writes `authz.permissions` directly.
2. Put the policies under test in a `MemoryPolicyStore` and build an `AbacModel` over it. Add a `FakeRbacModel` for the roles the scenario needs.
3. Activate both models in the root domain and boot it.
4. Check with `explain()`: the decision carries `trace.votes`, one vote per routed model, and an ABAC deny names its policy in `denies[].reason.policy`.
5. To change a policy mid-test, write to the store and call `invalidate` on the model; its next check waits for the reload.

```ts sample
import { DI } from '@spinajs/di';
import type { Decision } from '@spinajs/authz';
import { AbacModel, MemoryPolicyStore } from '@spinajs/authz-abac';
import { FakeRbacModel, testHost, userPrincipal, withAuthn } from '@spinajs/authz-testing';

const invoice = { type: 'invoice', id: '7' };

/** One line per routed model: its vote and the policies that denied. */
function votesOf(decision: Decision): string[] {
  return (decision.trace?.votes ?? []).map((vote) => {
    const denies = (vote.denies ?? []).map((d) => String(d.reason.policy ?? d.reason.code));
    return `${vote.model}: permit=${vote.permitWhen.op} deny=${vote.denyWhen.op} denies=[${denies.join(', ')}]`;
  });
}

export async function approvalsNeedMfa(): Promise<void> {
  const config = await testHost.installHost();
  try {
    config.set(['authz', 'permissions'], { 'invoice:approve': {} });

    // Signed in with a password only: assurance 'aal1'.
    const alice = withAuthn(userPrincipal('alice'));
    const store = new MemoryPolicyStore([
      {
        id: 'approvals-need-mfa',
        effect: 'deny',
        permissions: ['invoice:approve'],
        when: { not: { attr: 'principal.authn.assurance', eq: 'aal2' } },
        reason: 'mfa_required',
        priority: 100,
        source: 'memory',
      },
    ]);
    const abac = new AbacModel({ stores: [store] });
    testHost.activate(DI.RootContainer, 'root', new FakeRbacModel({ roles: { approver: ['invoice:*'] }, assignments: [{ subject: alice, role: 'approver' }] }));
    testHost.activate(DI.RootContainer, 'root', abac);
    const authz = await (await testHost.domains()).service('root');

    const denied = await authz.explain({ principal: alice, permission: 'invoice:approve', resource: invoice });
    console.log(denied.allowed, denied.reason?.code); // false mfa_required
    console.log(votesOf(denied)); // rbac permits; abac denies=[approvals-need-mfa]

    console.log(await authz.can(withAuthn(alice, { mfa: ['totp'] }), 'invoice:approve', invoice)); // true

    store.delete('approvals-need-mfa');
    abac.invalidate(['policy:approvals-need-mfa']);
    console.log(await authz.can(alice, 'invoice:approve', invoice)); // true
  } finally {
    await testHost.uninstallHost();
  }
}
```

## How it works

- `testHost.activate` registers each model as a factory named after its `name` (`rbac`, `abac`) and appends that name to `authz.models`. The root domain then boots as an app's would: `AbacModel.init` loads the store, checks every policy and fails on an unregistered permission ([Test host and DI isolation](../../authz-testing/05-test-host-and-di.md)).
- `explain()` evaluates every routed model, even after one decided, skips the decision caches, and attaches the trace. `denies[].reason` of an ABAC vote is `{ code, policy, priority, sortKey }`; `policy` is the policy id ([The vote](../01-abac-model.md#the-vote)).
- `withAuthn(alice, { mfa: ['totp'] })` returns a copy of the principal with `assurance: 'aal2'`, as `@spinajs/authn` sets it after a second factor.
- `MemoryPolicyStore.put` and `delete` change the store at once; `invalidate` makes the model reload its stores before its next check.

## Variations

- **Test a policy file before it ships.** `loadPolicy` checks one policy the way the model loads it (shape and condition grammar), without a host: see [Check a policy the way the model loads it](../02-policies.md#check-a-policy-the-way-the-model-loads-it).
- **Test admin writes.** Register the `MemoryPolicyStore` as `PolicyStore`, configure an admin guard (`authz.admin.guard.service`), and send `policy.put` through `authz.admin()`. The default `MemoryAuthzAdminBackend` runs the batch in memory; validation, permission and list checks run as in production ([Policy administration](../07-policy-administration.md#the-writable-store)).
- **Explain from a terminal or over HTTP.** `npx spinajs authz:explain user:42 invoice:approve invoice:7` ([CLI commands](../../authz-rbac/13-cli-commands.md)) or `GET /authz/explain` of `@spinajs/authz-http` ([Explain](../../authz-http/09-explain.md)).
- **Replay a denial from last week.** With the decision log and policy versions in the database, a logged decision is evaluated again with the policies of its instant, DB policies included ([Decision replay](../../authz-orm/10-decision-replay.md)).
- **Prove a property for every principal.** `@spinajs/authz-verify` checks assertions such as `never({ holder: 'public', permission: '*:delete' })` against the compiled policy, ABAC policies included ([Policies for everyone](../../authz-verify/01-assertions.md#policies-for-everyone-abac)).

## Pitfalls

- **A permission the test does not declare fails the boot.** Every exact permission of a policy must be in `authz.permissions`, also in tests.
- **Store changes without `invalidate` arrive late.** The model reads its store again only after an invalidation, or at the store check every `authz.abac.cache.policiesCheckSeconds` (60 s).
- **The CLI and HTTP explain build a bare principal.** No attributes and no `authn` facts, so `approvals-need-mfa` always denies there. In code, `explain()` uses the principal you pass.
- **`explain()` is not free.** It runs every model and is audited. Use it in tests and debugging, not on every request.
- **Load the testing kit from the built package.** Import `@spinajs/authz-testing` and `@spinajs/authz` from their package entries; two copies of authz in one DI root register two services.

## See also

- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md)
- [Permission checks in app tests](../../authz-testing/01-permission-checks-in-app-tests.md) in authz-testing
- [Fake models](../../authz-testing/03-fake-models.md) in authz-testing
- [Policy stores](../05-policy-stores.md)
