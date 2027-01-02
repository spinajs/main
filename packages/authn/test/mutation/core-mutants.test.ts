import 'mocha';
import { bites, throttleParams } from '@spinajs/authn-testing';
import type { HarnessFactory } from '@spinajs/authn-testing';
import { Autoinject } from '@spinajs/di';

import { AccountLinkService, AuthnImpersonationService, DefaultAuthnService, IdentityStatusCheck, IdentityStore, MemoryAuthnThrottle } from '../../src/index.js';
import type { AuthenticationResult, AuthnContext, AuthnThrottle, Credentials, ExternalSubject, IdentityRef, LinkResult, PeekVerdict, Principal, Session, SessionHandle, ThrottleParams } from '../../src/index.js';
import { buildCore, coreHarness, coreHarnessOf, pinConfiguration } from '../behaviour/harness.js';
import { Lockout, SuccessClearsIp } from './throttle-mutants.js';

/** Mutant (A05): verify first, count only what failed. */
class VerifyBeforeCount extends DefaultAuthnService {
  async authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const { Registry: registry, Throttle: throttle } = this;
    const s = registry.candidates(c)[0];
    if (!s) return super.authenticate(c, ctx);
    const outcome = await s.verify(c, ctx);
    if (outcome.ok) return super.authenticate(c, ctx);
    const gate = await throttle.attempt([...s.throttleKeys(c, ctx), ...(ctx.ip ? [{ kind: 'ip', value: ctx.ip }] : [])], 'login', ctx);
    return gate.allowed ? { status: 'failure', reason: 'invalid_credentials' } : { status: 'failure', reason: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
  }
}

/** Mutant (A02): an unknown account gets an answer of its own. */
class TellsUnknownAccounts extends DefaultAuthnService {
  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  async authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const r = await super.authenticate(c, ctx);
    return c.kind === 'password' && r.status === 'failure' && !(await this.Identities.findByLogin(String(c.login))) ? { ...r, reason: 'not_linked' } : r;
  }
}

/** Mutant (A02): a throttled answer does not say when to try again. */
class NoRetryAfter extends DefaultAuthnService {
  async authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const r = await super.authenticate(c, ctx);
    return r.status === 'failure' ? { status: 'failure', reason: r.reason } : r;
  }
}

/** Mutant (A02): a banned or deleted account is audited as an inactive one. */
class OneAuditReason extends DefaultAuthnService {
  async resolve(): Promise<void> {
    await super.resolve();
    const real = this.Status;
    this.Status = Object.assign(Object.create(real) as IdentityStatusCheck, {
      async refusal(...args: Parameters<IdentityStatusCheck['refusal']>): Promise<string | null> {
        const reason = await real.refusal(...args);
        return reason === 'banned' || reason === 'deleted' ? 'inactive' : reason;
      },
    });
  }
}

/** Mutant (SR-19): an event of a failed login carries the login. */
class PublishesLogin extends DefaultAuthnService {
  async authenticate(c: Credentials, ctx: AuthnContext): Promise<AuthenticationResult> {
    const r = await super.authenticate(c, ctx);
    if (c.kind === 'password' && r.status === 'failure') await this.Auditor.publishIn(ctx, { type: 'login', outcome: 'failure', data: { login: c.login } });
    return r;
  }
}

/** Mutant (A19): answers ok and changes nothing. */
class LinksNothing extends AccountLinkService {
  async link(_session: SessionHandle, { provider, subject }: ExternalSubject): Promise<LinkResult> {
    return { ok: true, link: { id: 'none', identity: { type: 'user', id: 'nobody' }, provider, subject, linkedAt: new Date() } };
  }
  async unlink(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
}

/** Mutant (SR-06): an expired impersonation only loses its marker, and the session stays the target's. */
class KeepsTargetAfterExpiry extends AuthnImpersonationService {
  async principalOf(stored: Session, ctx: AuthnContext): Promise<Principal | null> {
    return (await super.principalOf(stored, ctx)) ?? this.Principals.principalOf(stored.identity, { ...stored.facts, impersonator: undefined }, {});
  }
}

/** The service skips `succeed` after a clean peek, so this one never says clean. */
class PerRequestSuccessClearsIp extends SuccessClearsIp {
  async peek(...args: Parameters<MemoryAuthnThrottle['peek']>): Promise<PeekVerdict> {
    const verdict = await super.peek(...args);
    return verdict.allowed ? { allowed: true, clean: false } : verdict;
  }
}

/** Mutant (A05): counts nothing. */
class CountsNothing extends MemoryAuthnThrottle {
  async attempt(): Promise<{ allowed: true }> {
    return { allowed: true };
  }
}

/** Mutant (SR-06): only the target's status ends an impersonation; the impersonator's ban is not seen. */
class IgnoresImpersonatorBan extends AuthnImpersonationService {
  async principalOf(stored: Session, ctx: AuthnContext): Promise<Principal | null> {
    const actor = stored.facts.impersonator;
    if (!actor) return super.principalOf(stored, ctx);
    const real = this.Status;
    this.Status = Object.assign(Object.create(real) as IdentityStatusCheck, {
      async refusal(id: IdentityRef): Promise<string | null> {
        const reason = await real.refusal(id);
        return id.type === actor.type && id.id === actor.id && reason === 'banned' ? null : reason;
      },
    });
    try {
      return await super.principalOf(stored, ctx);
    } finally {
      this.Status = real;
    }
  }
}

const withService =
  (S: typeof DefaultAuthnService): HarnessFactory =>
  async (ctx) => {
    const parts = await buildCore(ctx.config);
    try {
      return coreHarnessOf({ ...parts, service: await parts.child.resolve(S) });
    } catch (e) {
      await parts.dispose();
      throw e;
    }
  };

const withImpersonation =
  (S: typeof AuthnImpersonationService): HarnessFactory =>
  async (ctx) => {
    const parts = await buildCore(ctx.config);
    try {
      const m = await parts.child.resolve(S);
      return {
        ...coreHarnessOf(parts),
        impersonation: {
          start: (session, target, c, reauth) => m.start(session, target, c, reauth),
          stop: (session, c) => m.stop(session, c),
          principalOf: async (session, c) => {
            const stored = await parts.sessions.restore(session.id);
            return stored && m.principalOf(stored, c);
          },
        },
      };
    } catch (e) {
      await parts.dispose();
      throw e;
    }
  };

const withAccountLinks =
  (S: typeof AccountLinkService): HarnessFactory =>
  async (ctx) => {
    const parts = await buildCore(ctx.config);
    try {
      const m = await parts.child.resolve(S);
      return { ...coreHarnessOf(parts), accountLinks: { link: (session, external, c) => m.link(session, external, c), unlink: (session, linkId, c) => m.unlink(session, linkId, c) } };
    } catch (e) {
      await parts.dispose();
      throw e;
    }
  };

/** The real service over a mutant of the throttle. */
const withServiceThrottle =
  (make: () => MemoryAuthnThrottle): HarnessFactory =>
  async (ctx) =>
    coreHarnessOf(await buildCore(ctx.config, { throttle: (_configuration, child) => pinConfiguration(make(), child) }));

const withThrottle =
  (make: (p: ThrottleParams) => AuthnThrottle): HarnessFactory =>
  (ctx) => {
    const params = throttleParams(ctx.config);
    return { throttle: { throttle: make(params), params } };
  };

const throttle = withThrottle((p) => new MemoryAuthnThrottle(p));

describe('N1 mutation checks', function () {
  this.timeout(600_000);
  it('a service that verifies before counting fails the A05 burst case', () => bites('A05 a parallel burst of logins verifies only free attempts', coreHarness, withService(VerifyBeforeCount)));

  it('a locking throttle fails the A06 owner case', () =>
    bites(
      'A06 SR-05 attacker cannot lock the owner out',
      throttle,
      withThrottle((p) => new Lockout(p)),
    ));

  it('a success that clears the whole ip key fails the D8 case', () =>
    bites(
      "A06 a success on an own account leaves other accounts' failures on the ip key",
      throttle,
      withThrottle((p) => new SuccessClearsIp(p)),
    ));

  it('an impersonation that ignores the impersonator ban fails SR-06', () => bites('A20 SR-06 banning the impersonator ends the impersonation', coreHarness, withImpersonation(IgnoresImpersonatorBan)));

  it('an answer of its own for an unknown account fails the A02 case', () => bites('A02 failures answer alike: unknown account', coreHarness, withService(TellsUnknownAccounts)));

  it('a throttled answer without Retry-After fails the A02 case', () => bites('A02 a throttled answer carries the same Retry-After for known and unknown logins', coreHarness, withService(NoRetryAfter)));

  it('one audit reason for every refused status fails the A02 case', () => bites('A02 banned, inactive and deleted keep distinct reasons in audit', coreHarness, withService(OneAuditReason)));

  it('a failed login that publishes its login string fails SR-19', () => bites('A21 SR-19 failed-login events carry no login string', coreHarness, withService(PublishesLogin)));

  for (const name of ["A19 linking needs the identity's own fresh session: fresh", 'A19 unlinking the last usable credential is refused: password and one link']) {
    it(`account links that change nothing fail ${name}`, () => bites(name, coreHarness, withAccountLinks(LinksNothing)));
  }

  it('an expired impersonation that stays the target fails SR-06', () => bites('A20 SR-06 impersonation expires after maxMinutes', coreHarness, withImpersonation(KeepsTargetAfterExpiry)));

  it('per-request calls counted before verify, without a peek, fail the A05 case', () =>
    bites(
      'A05 parallel per-request calls with a valid credential all verify',
      coreHarness,
      withServiceThrottle(() => Object.assign(new MemoryAuthnThrottle(), { peek: undefined })),
    ));

  it('a throttle that counts no per-request failure fails the A05 case', () =>
    bites(
      'A05 per-request failures are counted and back off',
      coreHarness,
      withServiceThrottle(() => new CountsNothing()),
    ));

  it('a per-request success that clears the whole ip key fails the A06 case', () =>
    bites(
      "A06 a per-request success leaves other credentials' failures on the ip key",
      coreHarness,
      withServiceThrottle(() => new PerRequestSuccessClearsIp()),
    ));
});
