import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, BOB, IP_A, IP_B, pw } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';
import type { ActionName, ActionPattern, BeforeContext } from '@spinajs/hooks';

import { AccountLinkService, AuthnImpersonationService } from '../../src/index.js';
import type { AuthnFacts, ExternalSubject } from '../../src/index.js';
import { aliceSession, callKeys, ctx, login, pendingAlice, seed, success } from '../support/core-app.js';
import { useHooked } from './hooked.js';

const T0 = new Date('2026-10-03T10:00:00Z');

/**
 * Writes into the objects its before hook gets, as a careless hook might, and records whether each write landed.
 * The action must not see any of it: the values under keys it does not declare mutable are the hook's own frozen copies.
 */
class InPlaceHook extends ActionHook {
  readonly landed: string[] = [];

  constructor(
    readonly actions: readonly ActionPattern[],
    private readonly write: (input: Record<string, Record<string, unknown>>) => void,
  ) {
    super();
  }

  before(ctx: BeforeContext<ActionName>): void {
    try {
      this.write(ctx.input as unknown as Record<string, Record<string, unknown>>);
      this.landed.push(ctx.action);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
    }
  }
}

describe('action hooks get copies: a write in place never reaches the action', function () {
  this.timeout(30000);

  const boot = useHooked();

  it('authn.login: the ctx a hook changes in place is not the one the throttle and the audit read', async () => {
    const hook = new InPlaceHook(['authn.login'], (i) => {
      i.ctx.ip = IP_B;
    });
    const p = await boot([hook]);
    await seed(p);
    success(await login(p));
    assert.deepStrictEqual(hook.landed, [], 'the write fails on a frozen copy');
    const keys = callKeys(p.attempts).flat();
    assert.ok(!keys.some((k) => k.includes(IP_B)), keys.join());
    for (const e of p.events.all()) assert.strictEqual(e.ip, IP_A);
  });

  it('authn.login.identified: a changed identity.id does not decide who gets the session', async () => {
    const hook = new InPlaceHook(['authn.login.identified'], (i) => {
      i.identity.id = 'bob-1';
    });
    const p = await boot([hook]);
    p.identities.add({ id: 'bob-1', login: BOB.login });
    const a = await seed(p);
    const r = success(await login(p));
    assert.deepStrictEqual(hook.landed, []);
    assert.deepStrictEqual(r.identity, a);
    assert.deepStrictEqual((await p.sessions.restore(r.session!.id))?.identity, a);
  });

  it('authn.login.identified: a changed external.sid does not reach the session facts', async () => {
    const subject: ExternalSubject = { provider: 'kit-idp', subject: 'sub-1', sid: 'idp-1' };
    const hook = new InPlaceHook(['authn.login.identified'], (i) => {
      i.external.sid = 'idp-other';
    });
    const p = await boot([hook]);
    const a = await seed(p);
    await p.links.link(a, subject);
    p.externalSubjects.set('sub-1', subject);
    const r = success(await p.service.authenticate({ kind: 'external', provider: 'kit-idp', payload: { subject: 'sub-1' } }, ctx()));
    assert.deepStrictEqual(hook.landed, []);
    assert.strictEqual((await p.sessions.restore(r.session!.id))?.facts.external?.sid, 'idp-1');
  });

  it('authn.mfa.verify: a changed pending.id does not decide which session is elevated', async () => {
    const hook = new InPlaceHook(['authn.mfa.verify'], (i) => {
      i.pending.id = 'another-session';
    });
    const p = await boot([hook]);
    const { a, pending } = await pendingAlice(p);
    const { id } = pending;
    success(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()));
    assert.deepStrictEqual(hook.landed, []);
    assert.strictEqual(pending.id, id, "the caller's handle is untouched");
  });

  it('authn.reauth: a changed credentials.password is not what the strategy verifies', async () => {
    const hook = new InPlaceHook(['authn.reauth'], (i) => {
      i.credentials.password = ALICE.password;
    });
    const p = await boot([hook]);
    const { session } = await aliceSession(p);
    assert.strictEqual(await p.service.reauthenticate(session, pw(ALICE.login, 'Wrong-Pass-9876'), ctx({ purpose: 'reauth', session })), false);
    assert.deepStrictEqual(hook.landed, []);
  });

  it('authn.impersonation.start: a changed target.id does not decide whom the actor becomes', async () => {
    const hook = new InPlaceHook(['authn.impersonation.start'], (i) => {
      i.target.id = 'carol-1';
    });
    const p = await boot([hook]);
    const a = await seed(p);
    const b = await seed(p, BOB);
    p.identities.add({ id: 'carol-1', login: 'carol@example.test' });
    const admin: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: T0 };
    const session = await p.sessions.issue(a, admin);
    const svc = await p.child.resolve(AuthnImpersonationService);
    const r = await svc.start(session, b, ctx({ now: new Date(T0.getTime() + 10_000) }));
    assert.ok(r.ok, 'impersonation starts');
    assert.deepStrictEqual(hook.landed, []);
    assert.strictEqual((await p.sessions.restore(r.session.id))?.identity.id, b.id);
    assert.ok(p.events.ofType('impersonation.start').every((e) => e.identity?.id === b.id));
  });

  it('authn.link: a changed external.subject is not what gets linked', async () => {
    const hook = new InPlaceHook(['authn.link'], (i) => {
      i.external.subject = 'g-stolen';
    });
    const p = await boot([hook]);
    const { session } = await aliceSession(p);
    const svc = await p.child.resolve(AccountLinkService);
    const r = await svc.link(session, { provider: 'kit-g', subject: 'g-alice' }, ctx({ purpose: 'link', session }));
    assert.ok(r.ok);
    assert.deepStrictEqual(hook.landed, []);
    assert.strictEqual(r.link.subject, 'g-alice');
    assert.strictEqual(await p.links.find('kit-g', 'g-stolen'), null);
  });
});
