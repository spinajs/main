import { AutoinjectNamedService, Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Hooks } from '@spinajs/hooks';
import type { RunRefusal } from '@spinajs/hooks';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthenticationResult, AuthnContext, IdentityRef } from '../contracts/credentials.js';
import { MfaPolicy } from '../contracts/mfa.js';
import type { AuthnFacts } from '../contracts/principal.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import type { Session } from '../contracts/session-state.js';
import { AuthnThrottle, identityThrottleKeys, ipv6PrefixOf } from '../contracts/throttle.js';
import type { ThrottleKey } from '../contracts/throttle.js';
import { RECOVERY_STEP } from '../flow/default-mfa-policy.js';
import { MFA_POLICY_SERVICE } from '../flow/select-policy.js';
import { hookFailure } from '../hooks.js';
import type { HookFailure } from '../hooks.js';
import { IdentityStatusCheck } from '../identity/identity-status-check.js';
import { isValidField, mfaResponseField, mfaStepField } from '../schemas/fields.js';
import { errorClass } from '../support/guards.js';
import { AUTHN_THROTTLE_SERVICE } from '../throttle/select.js';
import { aboutOf, fail, policyRefusal } from './answers.js';
import type { Failure, MfaAbout, Success } from './answers.js';
import { AuthnSessionStart } from './session-start.js';

/**
 * The second factor of a login (`completeMfa`) and of a live session (`stepUp`).
 *
 * `completeMfa` asks the policy again instead of reading the steps the pending session was issued with (D15 for
 * every pending session). The required steps are alternatives: passing any one of them, or a recovery code (D6),
 * elevates the session to aal2.
 */
@PerChildInstance()
export class AuthnSecondFactor extends AsyncService {
  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(AuthnSessionStart)
  protected Start: AuthnSessionStart;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @AutoinjectNamedService('authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE)
  protected Policy: MfaPolicy;

  @AutoinjectNamedService('authn.throttle.service', AuthnThrottle, AUTHN_THROTTLE_SERVICE)
  protected Throttle: AuthnThrottle;

  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  public async completeMfa(pending: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const stored = await this.Sessions.restore(pending.id);
    if (!stored || stored.handle.state !== 'pending') return this.mfaFailed(ctx, { reason: 'not_pending' });
    return this.attempt(stored, step, response, ctx, (raise, onRefused) => this.Hooks.run('authn.mfa.verify', { pending, step, response, ctx }, raise, { mutable: [], onRefused }));
  }

  public async stepUp(session: SessionHandle, step: string, response: string, ctx: AuthnContext): Promise<AuthenticationResult> {
    const stored = await this.Sessions.restore(session.id);
    if (!stored || stored.handle.state !== 'active') return this.mfaFailed(ctx, { reason: 'not_active' });
    // The target's factor must not raise the session an impersonator acts in (M6).
    if (stored.facts.impersonator !== undefined) return this.mfaFailed(ctx, { reason: 'impersonation' }, aboutOf(stored.identity, stored.facts));
    return this.attempt(stored, step, response, ctx, (raise, onRefused) => this.Hooks.run('authn.session.stepUp', { session, step, response, ctx }, raise, { mutable: [], onRefused }));
  }

  /** The throttle and the field check, then `run`: the action of the caller around the code and the new session. */
  private async attempt(
    stored: Session,
    step: string,
    response: string,
    ctx: AuthnContext,
    run: (raise: () => Promise<AuthenticationResult>, onRefused: (refusal: RunRefusal) => Promise<Failure>) => Promise<AuthenticationResult>,
  ): Promise<AuthenticationResult> {
    const about = aboutOf(stored.identity, stored.facts);
    const keys = identityThrottleKeys(stored.identity, ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix));
    const gate = await this.Throttle.attempt(keys, 'mfa', ctx);
    if (!gate.allowed) {
      await this.Auditor.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', ...about });
      return { status: 'failure', reason: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    // Past the throttle, so it counts, and before the action hooks, which never see malformed input.
    if (!isValidField(mfaStepField, step) || !isValidField(mfaResponseField, response)) return this.mfaFailed(ctx, { reason: 'malformed' }, about);
    return run(
      () => this.raiseSession(stored, step, response, keys, about, ctx),
      (refusal) => this.mfaFailed(ctx, hookFailure(refusal), about),
    );
  }

  /** The code, the status read again and the session at aal2: a pending one completes its login, an active one steps up. */
  private async raiseSession(stored: Session, step: string, response: string, keys: readonly ThrottleKey[], about: MfaAbout, ctx: AuthnContext): Promise<AuthenticationResult> {
    const { identity, handle } = stored;
    const login = handle.state === 'pending';
    let refused: string | null;
    try {
      refused = await this.mfaRefusal(identity, stored.facts, step, response, login);
    } catch (err) {
      return this.mfaFailed(ctx, policyRefusal(err, 'step_error'), about);
    }
    if (refused) return this.mfaFailed(ctx, { reason: refused }, about);

    // An account banned or deleted since its login must not get in: its session ends.
    try {
      refused = await this.Status.refusal(identity);
      if (refused) await this.Sessions.revoke(handle);
    } catch (err) {
      return this.mfaFailed(ctx, { reason: 'store_error', data: { error: errorClass(err) } }, about);
    }
    if (refused) return this.mfaFailed(ctx, { reason: refused }, about, login ? 'login' : 'mfa.verify');

    let session: SessionHandle;
    let facts: Success['facts'];
    try {
      const raised = { assurance: 'aal2' as const, mfa: [step], mfaAt: ctx.now };
      session = login ? await this.Sessions.elevate(handle, raised) : await this.Sessions.reissue(handle, raised);
      const now = await this.Sessions.restore(session.id);
      if (!now) throw new InvalidOperation('the session raised to aal2 is gone');
      const { authenticatedAt: _at, ...rest } = now.facts;
      facts = rest;
      await this.Throttle.succeed(keys, 'mfa');
    } catch (err) {
      return this.mfaFailed(ctx, { reason: 'session_error', data: { error: errorClass(err) } }, about);
    }
    const done = aboutOf(identity, facts);
    const success: Success = { status: 'success', identity, facts, session };
    const ended = login ? await this.Start.runHooks('mfa', success, ctx, done) : null;
    if (ended) return ended;
    await this.Start.announce(ctx, session, { type: 'mfa.verify', outcome: 'success', ...done }, { ...(login ? { type: 'login' } : { type: 'session.rotate', reason: 'step_up' }), outcome: 'success', ...done });
    return success;
  }

  private async mfaFailed(ctx: AuthnContext, why: HookFailure, about?: MfaAbout, type: 'mfa.verify' | 'login' = 'mfa.verify'): Promise<Failure> {
    await this.Auditor.publishIn(ctx, { type, outcome: 'failure', ...why, ...about });
    return fail('invalid_credentials');
  }

  /**
   * Null when the second factor passed, else the audit reason. For a `login` the steps the policy requires now are
   * alternatives; `recovery` goes to the first enrolled step that takes recovery codes (D6). The step named as the
   * login's method is the login's own factor, so it is never the second one.
   * A step-up takes every configured step the identity is enrolled in instead: the login that issued an aal1 session
   * needed no step, so the policy may require none for its method.
   */
  private async mfaRefusal(id: IdentityRef, facts: AuthnFacts, step: string, response: string, login: boolean): Promise<string | null> {
    const allowed = login ? await this.Policy.required(id, { method: facts.method, strategy: facts.strategy }) : await this.enrolledSteps(id);
    if (allowed.length === 0) return 'no_steps';
    const steps = await this.Policy.steps();
    if (step === RECOVERY_STEP) {
      for (const s of steps.values()) {
        if (typeof s.verifyRecovery === 'function' && (await s.enrolled(id))) return (await s.verifyRecovery(id, response)) === true ? null : 'invalid_code';
      }
      return 'no_recovery_step';
    }
    if (step === facts.method) return 'same_factor';
    const s = allowed.includes(step) ? steps.get(step) : undefined;
    if (!s) return 'unknown_step';
    // Under force the required step may be one the identity has not enrolled; the MfaStep contract does not oblige verify to refuse that.
    if (!(await s.enrolled(id))) return 'not_enrolled';
    return (await s.verify(id, response)) === true ? null : 'invalid_code';
  }

  private async enrolledSteps(id: IdentityRef): Promise<string[]> {
    const enrolled: string[] = [];
    for (const s of (await this.Policy.steps()).values()) if (await s.enrolled(id)) enrolled.push(s.name);
    return enrolled;
  }
}
