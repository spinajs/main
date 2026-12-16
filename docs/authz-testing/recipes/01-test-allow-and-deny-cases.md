# Test allow and deny cases against the real engine

Write the access rules of a feature as a table of cases: who, which permission, which resource, allowed or not, and why not. Each case runs through the real `AuthzService` (combining, caches, ceilings, audit), while a fake role model and a fake resource tree replace the database.

## When to use

- A service, job or controller calls `authz().assert()` or `can()`, and you want a test per rule without migrations or seed data.
- You want to pin the deny reason (`no_access`, `out_of_scope`, ...) as well as the answer, so a refactor of the rules cannot change why a caller is refused.
- A test must grant or revoke a role halfway through and see the next check change.

## What you need

- Packages: `@spinajs/authz-testing` (dev dependency), `@spinajs/authz`, `@spinajs/di`, mocha and chai
- Nothing else: `testHost` puts an in-memory `TestConfiguration` in the DI root, so no config file or database is read.

## Steps

1. Install the host once per file with `testHost.installHost()`, and remove it in `after` with `testHost.uninstallHost()`.
2. In `beforeEach`, write the `authz.*` keys the host reads: the permissions and a `combine` route to your model.
3. Build a `FakeRbacModel` (a role map: role → permission globs, plus assignments) and activate it with `testHost.activate`.
4. Register what else the engine needs: a `FakeAdapter` that knows which org each invoice belongs to, so a role held at the org reaches its invoices, and a `RecordingAudit` to assert on denials.
5. Boot the root service with `(await testHost.domains()).service('root')`, and call `testHost.resetHost()` in `afterEach` so every test boots its own.
6. Run each case through `check()`. It returns the `Decision` with `allowed` and, for a denial, `reason.code`.
7. To test the app code itself, run it under a principal with `runAs`: `authz().current()` inside it returns that principal.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { AccessDenied, DecisionAudit, ResourceAdapter, authz } from '@spinajs/authz';
import type { AuthzService, Principal, ResourceRef } from '@spinajs/authz';
import { FakeAdapter, FakeRbacModel, RecordingAudit, agentPrincipal, testHost, userPrincipal } from '@spinajs/authz-testing';

// The code under test, as the app has it.
export async function approveInvoice(invoiceId: string): Promise<string> {
  await authz().assert(authz().current(), 'invoice:approve', { type: 'invoice', id: invoiceId });
  return `approved ${invoiceId}`;
}

const alice = userPrincipal('alice');
const bob = userPrincipal('bob');
const carol = userPrincipal('carol');
const readBot = agentPrincipal('read-bot', alice, { permissions: ['invoice:read'] });

const acme = { type: 'org', id: 'acme' };
const inv7 = { type: 'invoice', id: '7' };
const inv8 = { type: 'invoice', id: '8' };

const invoices = new FakeAdapter({
  types: ['invoice'],
  rows: { invoice: [{ id: '7' }, { id: '8' }] },
  parents: [
    [inv7, acme],
    [inv8, acme],
  ],
});

interface Case {
  readonly who: Principal;
  readonly permission: string;
  readonly resource: ResourceRef;
  readonly allowed: boolean;
  readonly reason?: string;
}

const cases: Case[] = [
  { who: alice, permission: 'invoice:approve', resource: inv7, allowed: true },
  { who: carol, permission: 'invoice:read', resource: inv7, allowed: true },
  { who: carol, permission: 'invoice:approve', resource: inv7, allowed: false, reason: 'no_access' },
  { who: bob, permission: 'invoice:read', resource: inv7, allowed: false, reason: 'no_access' },
  { who: readBot, permission: 'invoice:read', resource: inv7, allowed: true },
  { who: readBot, permission: 'invoice:approve', resource: inv7, allowed: false, reason: 'out_of_scope' },
];

describe('invoice permissions', () => {
  let service: AuthzService;
  let audit: RecordingAudit;
  let rbac: FakeRbacModel;

  before(() => testHost.installHost());
  after(() => testHost.uninstallHost());

  beforeEach(async () => {
    const config = testHost.config();
    config.set(['authz', 'permissions'], { 'invoice:read': {}, 'invoice:approve': {} });
    config.set(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });

    rbac = new FakeRbacModel({
      roles: { approver: ['invoice:*'], clerk: ['invoice:read'] },
      assignments: [
        { subject: alice, role: 'approver' },
        { subject: carol, role: 'clerk', scope: acme },
      ],
    });
    testHost.activate(DI.RootContainer, 'root', rbac);
    testHost.registerInRoot(ResourceAdapter, testHost.instance(invoices));
    audit = new RecordingAudit();
    testHost.registerInRoot(DecisionAudit, testHost.instance(audit));

    service = await (await testHost.domains()).service('root');
  });

  afterEach(() => testHost.resetHost());

  for (const c of cases) {
    it(`${c.who.id} ${c.allowed ? 'may' : 'may not'} ${c.permission} ${c.resource.type}:${c.resource.id}`, async () => {
      const decision = await service.check({ principal: c.who, permission: c.permission, resource: c.resource });
      expect(decision.allowed).to.equal(c.allowed);
      expect(decision.reason?.code).to.equal(c.reason);
    });
  }

  it('approveInvoice runs for an approver and is refused and audited for others', async () => {
    expect(await service.runAs(alice, 'test', () => approveInvoice('7'))).to.equal('approved 7');

    let error: unknown;
    try {
      await service.runAs(bob, 'test', () => approveInvoice('7'));
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(AccessDenied);
    expect(audit.of('deny')).to.have.length(1);
  });

  it('sees a role granted during the test', async () => {
    expect(await service.can(bob, 'invoice:approve', inv7)).to.equal(false);
    rbac.assign({ subject: bob, role: 'approver', scope: inv7 });
    expect(await service.can(bob, 'invoice:approve', inv7)).to.equal(true);
    expect(await service.can(bob, 'invoice:approve', inv8)).to.equal(false);
  });
});
```

## How it works

- `testHost.activate(DI.RootContainer, 'root', rbac)` registers the model under `AuthorizationModel` with the name `rbac` and appends it to `authz.models`; `authz.combine` routes every type to it by that name.
- `service('root')` boots the root domain as an app does: permissions from config, model `init`, the boot checks. `authz()` then returns that service, so the code under test needs no change.
- The engine asks the `FakeAdapter` for the ancestors of `invoice:7` (`[invoice:7, org:acme, GLOBAL]`). `FakeRbacModel` permits when a role is assigned at any node of that path: carol's clerk role at `org:acme` reaches both invoices.
- `agentPrincipal(..., { permissions })` builds a ceiling with reason `out_of_scope`. The engine intersects it with what alice holds, so the bot may read but not approve, whatever alice's roles allow.
- `assign()` changes the model's `version()`, which drops the cached decisions: the next check sees the new role.

The whole host flow is in [Permission checks in app tests](../01-permission-checks-in-app-tests.md); every principal builder is in [Principal builders](../02-principals.md).

## Variations

- **Script exact votes** instead of roles: `new StaticModel({ name: 'payouts', votes: { 'payout:create@payout': { permitWhen: TRUE } } })`, with deny reasons and failure modes (`throws`, `error`, `delayMs`). See [Fake models](../03-fake-models.md).
- **Relationship rules**: `FakeTupleModel` over a `FakeTupleStore` answers "viewer of the parent folder" style rules ([Fake models](../03-fake-models.md#faketuplemodel-and-faketuplestore)).
- **Your real roles**: activate the `RbacModel` of `@spinajs/authz-rbac` over memory stores instead of the fake, to test the role config you ship.
- **See why a check decided**: `service.explain({ principal, permission, resource })` returns the decision with `trace` set: the routed models and each model's vote.
- **Row rules**: pass the loaded row as the fourth argument of `can`/`assert` (`subject`), and the residuals of the votes are evaluated against it.

## Pitfalls

- **A role at an org does not reach an invoice the engine cannot place.** Without the adapter, nothing places `invoice:7` under `org:acme`, and carol is denied. Give every resource type of a test an adapter or a `FakeScopeResolver`.
- **A model registered after `service('root')` is not routed.** Activate models in `beforeEach` before the boot, or call `testHost.resetRoot()` and boot again.
- **`StaticModel.respond()` keeps `version()`.** A repeated check returns the cached decision; call `.bump()` after it, or set `authz.cache.maxEntries` to `0`.
- **Do not call `DI.clearCache()` between tests.** It wipes registrations other packages make at import time. `resetHost()` and `uninstallHost()` remove exactly what the host and the test added.

## See also

- [Permission checks in app tests](../01-permission-checks-in-app-tests.md)
- [Fake adapters, contexts and recorders](../04-fake-adapters-and-contexts.md)
- [Test host and DI isolation](../05-test-host-and-di.md)
- [Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md) in authz
- [Limit a token or an agent to part of a user's rights](../../authz/recipes/04-limit-a-token-or-an-agent.md) in authz
