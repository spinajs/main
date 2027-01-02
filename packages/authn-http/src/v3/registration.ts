import { Autoinject, LazyInject, PerChildInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { AuthnAudit } from '@spinajs/authn';
import { IdentityRegistrar, PasswordService } from '@spinajs/authn/contracts';
import type { AuthnContext, PasswordViolation } from '@spinajs/authn/contracts';
import { ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';

import type { RegistrationInput, RegistrationOutput } from '../hooks.js';

export interface RegistrationRequest {
  readonly login: string;
  readonly email: string;
  readonly password: string;
}

/** What the caller may know. `refused` carries the code of an `authn.registration` hook, `invalid` the field the registrar refused. */
export type RegistrationAnswer =
  | { readonly status: 'accepted' }
  | { readonly status: 'password_rejected'; readonly violations: readonly PasswordViolation[] }
  | { readonly status: 'refused'; readonly code: string }
  | { readonly status: 'invalid'; readonly field?: string };

/**
 * A refusal of an action the registrar runs (users.create, authn.password.set): an ActionRefused or ActionHookFailed
 * escaping it, or the InvalidArgument on the password users makes of a refused set; the policy was checked before.
 */
function nestedRefusalOf(err: unknown): { reason: string; action?: string } | null {
  if (err instanceof ActionRefused) return { reason: `hook:${err.code}`, action: err.action };
  if (err instanceof ActionHookFailed) return { reason: 'hook_error', action: err.action };
  if (err instanceof InvalidArgument && err.fieldName === 'password') return { reason: 'password_refused' };
  return null;
}

/** The password breaks the policy for the login or email a hook set. */
class RejectedForHookedValues extends Error {
  constructor(readonly violations: readonly PasswordViolation[]) {
    super('the password breaks the policy for the registration the hooks left');
  }
}

/** A self-service registration: the password policy, the `authn.registration` action around the registrar, the audit entry. */
@PerChildInstance()
export class SelfRegistration {
  @LazyInject(PasswordService)
  protected Passwords!: Promise<PasswordService>;

  @LazyInject(IdentityRegistrar)
  protected Registrar!: Promise<IdentityRegistrar>;

  @Autoinject(Hooks)
  protected Hooks!: Hooks;

  @LazyInject(AuthnAudit)
  protected Audit!: Promise<AuthnAudit>;

  /** A created account and a taken address are both `accepted`; only the audit entry tells them apart. */
  public async register(request: RegistrationRequest, ctx: AuthnContext): Promise<RegistrationAnswer> {
    const { login, email, password } = request;
    const violations = await (await this.Passwords).check(password, { login, email });
    if (violations.length > 0) return { status: 'password_rejected', violations };

    let result: RegistrationOutput;
    try {
      result = await runHookedAction(this.Hooks, 'authn.registration', { login, email, ctx }, (input) => this.registered(input, request, ctx), { mutable: ['login', 'email'] });
    } catch (err) {
      return this.refused(err, ctx);
    }

    const created = result.status === 'created';
    await (await this.Audit).publishIn(ctx, { type: 'identity.register', outcome: created ? 'success' : 'failure', identity: result.id, ...(created ? {} : { reason: 'exists' }) });
    return { status: 'accepted' };
  }

  /** What a registration that threw answers; an error that is no refusal is rethrown. */
  private async refused(err: unknown, ctx: AuthnContext): Promise<RegistrationAnswer> {
    if (err instanceof RejectedForHookedValues) return { status: 'password_rejected', violations: err.violations };
    const refusal = hookRefusalOf(err, 'authn.registration');
    if (refusal) {
      await (await this.Audit).publishIn(ctx, { type: 'identity.register', outcome: 'failure', reason: refusal.reason });
      return { status: 'refused', code: refusal.code };
    }
    // Only a new address reaches what the registrar runs inside it, so its refusals answer as a taken one does.
    const nested = nestedRefusalOf(err);
    if (nested) {
      await (await this.Audit).publishIn(ctx, { type: 'identity.register', outcome: 'failure', reason: nested.reason, ...(nested.action ? { data: { action: nested.action } } : {}) });
      return { status: 'accepted' };
    }
    if (err instanceof InvalidArgument) return { status: 'invalid', field: err.fieldName };
    throw err;
  }

  /** The registration with the login and email the hooks left; values a hook changed meet the password policy again. */
  private async registered({ login, email }: RegistrationInput, asked: RegistrationRequest, ctx: AuthnContext): Promise<RegistrationOutput> {
    if (typeof login !== 'string' || typeof email !== 'string') throw new InvalidArgument('login and email must be strings', typeof login !== 'string' ? 'login' : 'email');
    const { password } = asked;
    if (login !== asked.login || email !== asked.email) {
      const violations = await (await this.Passwords).check(password, { login, email });
      if (violations.length > 0) throw new RejectedForHookedValues(violations);
    }
    return (await this.Registrar).register({ login, email, password }, ctx);
  }
}
