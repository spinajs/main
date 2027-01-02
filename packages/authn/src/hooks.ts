import type { AuthenticationResult, AuthnContext, Credentials, ExternalSubject, IdentityRef } from './contracts/credentials.js';
import type { CredentialAdminAction } from './contracts/hooks.js';
import type { Ceiling, Principal } from './contracts/principal.js';
import type { SessionHandle } from './contracts/session.js';
import type { Session } from './contracts/session-state.js';
import type { ImpersonationStart } from './impersonation/impersonation-service.js';
import type { LinkResult } from './link/account-link-service.js';
import { isConstructor } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { frozenCopy, isStrictPlainObject } from '@spinajs/util';
import { ActionHook, ActionHookFailed, ActionRefused } from '@spinajs/hooks';
import type { ActionName, ActionPattern, BeforeContext, Hooks, RunRefusal } from '@spinajs/hooks';

/**
 * `authn.login`: `AuthnService.authenticate` of a login (not of a per-request credential), before the throttle
 * and every strategy. A hook here must not branch on whether the account exists: its refusal is fast, so the timing
 * would tell. Rules that need the account belong in `authn.login.identified`.
 */
export interface AuthnLoginInput {
  credentials: Credentials;
  readonly ctx: AuthnContext;
}

/** `authn.login.identified`: an interactive login whose identity is known and whose status allows it, before MFA and the session. */
export interface AuthnLoginIdentifiedInput {
  readonly identity: IdentityRef;
  /** The strategy's configured name, e.g. `local` or `oidc:<provider>`. */
  readonly strategy: string;
  readonly method: string;
  /** The mapped subject of an external login (OIDC), its claims included. */
  readonly external?: ExternalSubject;
  /** The strategy's attributes; they reach PrincipalFactory as `extra.attributes`, where a PrincipalAttributeProvider key wins. */
  attributes: Readonly<Record<string, unknown>>;
  readonly ctx: AuthnContext;
}

export interface AuthnMfaVerifyInput {
  readonly pending: SessionHandle;
  readonly step: string;
  readonly response: string;
  readonly ctx: AuthnContext;
}

export interface AuthnReauthInput {
  readonly session: SessionHandle;
  readonly credentials: Credentials;
  readonly ctx: AuthnContext;
}

export interface AuthnStepUpInput {
  readonly session: SessionHandle;
  readonly step: string;
  readonly response: string;
  readonly ctx: AuthnContext;
}

/**
 * `authn.impersonation.start`: a start that every check passed, the one of the registered ImpersonationGuard included.
 * A hook can only refuse it.
 */
export interface AuthnImpersonationStartInput {
  readonly session: SessionHandle;
  readonly target: IdentityRef;
  /** The actor as the ImpersonationGuard judged it: its own facts through this session, narrowed by its role switch. */
  readonly actor: Principal;
  readonly ctx: AuthnContext;
}

/**
 * `authn.session.start`: the active session a login (`kind: 'login'`) or an MFA completion (`'mfa'`) has just issued,
 * before the login is audited as a success; a pending login, a step-up and a re-authentication start none. A hook may
 * set `ceiling`, which the session stores as its ActiveRole, the key a role switch writes: `{ roles: [role] }`, or
 * `{ roles: [] }` for none; undefined keeps every held role. A refusal, a failed hook or any other ceiling ends the
 * session and fails the login as a wrong password does.
 */
export interface AuthnSessionStartInput {
  readonly kind: 'login' | 'mfa';
  readonly session: SessionHandle;
  readonly principal: Principal;
  ceiling?: Ceiling;
  readonly ctx: AuthnContext;
}

export interface AuthnImpersonationStopInput {
  readonly session: SessionHandle;
  readonly ctx: AuthnContext;
}

/** A Session as plain data, which the runner can copy: an instance would be passed to the hooks as it is. */
export type HookedSession = Pick<Session, 'handle' | 'identity' | 'facts' | 'data'>;

/** `authn.role.switch`: a session is about to narrow itself to `role`, which its identity holds. */
export interface RoleSwitchInput {
  readonly session: HookedSession;
  readonly role: string;
  readonly ctx: AuthnContext;
}

export interface AuthnLinkInput {
  readonly session: SessionHandle;
  readonly external: ExternalSubject;
  readonly ctx: AuthnContext;
}

export interface AuthnUnlinkInput {
  readonly session: SessionHandle;
  readonly linkId: string;
  readonly ctx: AuthnContext;
}

declare module '@spinajs/hooks' {
  interface HookActions {
    'authn.login': { input: AuthnLoginInput; output: AuthenticationResult };
    'authn.login.identified': { input: AuthnLoginIdentifiedInput; output: AuthenticationResult };
    'authn.mfa.verify': { input: AuthnMfaVerifyInput; output: AuthenticationResult };
    'authn.reauth': { input: AuthnReauthInput; output: boolean };
    'authn.session.stepUp': { input: AuthnStepUpInput; output: AuthenticationResult };
    /** The output is the ceiling the session started with. */
    'authn.session.start': { input: AuthnSessionStartInput; output: Ceiling | undefined };
    'authn.impersonation.start': { input: AuthnImpersonationStartInput; output: ImpersonationStart };
    'authn.impersonation.stop': { input: AuthnImpersonationStopInput; output: SessionHandle | null };
    /** The output is the principal narrowed to the role. */
    'authn.role.switch': { input: RoleSwitchInput; output: Principal };
    'authn.link': { input: AuthnLinkInput; output: LinkResult };
    'authn.unlink': { input: AuthnUnlinkInput; output: { ok: boolean } };
  }
}

/** What the audit says of a run that hooks stopped: `hook:<code>` for a refusal, `hook_error` (with the hook class and why) for a hook that failed. */
export interface HookFailure {
  readonly reason: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface HookRefusal extends HookFailure {
  /** The code a refused action answers with: the hook's, or `hook_error` for a hook that failed. */
  readonly code: string;
}

/** The reason and data of the failure event an action's `onRefused` publishes. */
export const hookFailure = (refusal: RunRefusal): HookFailure => (refusal instanceof ActionRefused ? { reason: `hook:${refusal.code}` } : { reason: 'hook_error', data: { hook: refusal.hook, failure: refusal.reason } });

/** The refusal of an error `Hooks.run(action, ...)` threw for its own hooks, or null for any other error, which the caller handles as before. */
export function hookRefusalOf(err: unknown, action: ActionName): HookRefusal | null {
  // A nested action's refusal is that action's to answer; one escaping it is not this action's refusal.
  if (!(err instanceof ActionRefused || err instanceof ActionHookFailed) || err.action !== action) return null;
  return { code: err.code, ...hookFailure(err) };
}

/**
 * `authn.admin.credentials`: an administrator acts on another user's credentials, through authn-http's credential admin
 * routes or users-http's admin routes that end a user's sessions, change its login or hand out its invitation link.
 * `actor` is the caller's principal, its authn facts included, so a CredentialAdminRule can judge it.
 */
export interface CredentialAdminInput {
  readonly actor: Principal;
  readonly target: IdentityRef;
  readonly action: CredentialAdminAction;
}

declare module '@spinajs/hooks' {
  interface HookActions {
    /** The output is the route's answer body; `{}` for a route that answers none. */
    'authn.admin.credentials': { input: CredentialAdminInput; output: Readonly<Record<string, unknown>> };
  }
}

/** The codes a CredentialAdminRule refuses with; `not_found` answers 404, the others 403. */
export type CredentialAdminRefusal = 'forbidden' | 'protected_role' | 'escalation' | 'not_found';
export type CredentialAdminVerdict = { readonly ok: true } | { readonly ok: false; readonly code: CredentialAdminRefusal };

export const CREDENTIAL_ADMIN_REFUSALS: ReadonlySet<string> = new Set<CredentialAdminRefusal>(['forbidden', 'protected_role', 'escalation', 'not_found']);

/** A CredentialAdminRule's `order`: before the hooks of the default order, so they only see actions a rule admitted. */
export const CREDENTIAL_ADMIN_RULE_ORDER = -1000;

/** The `target` copies of the runs a rule admitted, one made per run, so no other run can pass for an admitted one. */
const admitted = new WeakSet<object>();

/**
 * Who may administer whose credentials: a before hook on `authn.admin.credentials` that refuses with the code of its
 * verdict; any answer but `ok: true` refuses `forbidden`. users registers AuthzCredentialAdminRule.
 *
 * Fails closed: while no rule is registered the credential admin routes of authn-http are off (404), and an action no
 * rule admitted (none registered, or one registered after the hooks runner was resolved) is refused `forbidden`. The
 * routes find a rule by its class, so register it as a class: `@Injectable(ActionHook)`, not a factory.
 */
export abstract class CredentialAdminRule extends ActionHook<'authn.admin.credentials'> {
  readonly actions: readonly ActionPattern[] = ['authn.admin.credentials'];
  readonly order: number = CREDENTIAL_ADMIN_RULE_ORDER;

  /** `not_found` for a target the rule does not know; it answers 404, as an id that names no user does. */
  abstract allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict>;

  public async before(ctx: BeforeContext<'authn.admin.credentials'>): Promise<void> {
    const { actor, target, action } = ctx.input;
    const verdict: unknown = await this.allowed(actor, target, action);
    // A rule written past the types may answer anything; only `ok: true` admits.
    if ((verdict as { ok?: unknown } | null)?.ok !== true) ctx.refuse(credentialAdminRefusalOf(verdict));
    admitted.add(target);
  }
}

function credentialAdminRefusalOf(verdict: unknown): CredentialAdminRefusal {
  const code = (verdict as { code?: unknown } | null)?.code;
  return typeof code === 'string' && CREDENTIAL_ADMIN_REFUSALS.has(code) ? (code as CredentialAdminRefusal) : 'forbidden';
}

/** True while `container` (or an ancestor) registers a CredentialAdminRule class as an ActionHook. */
export function credentialAdminRuleRegistered(container: IContainer): boolean {
  const types = (container.getRegisteredTypes(Array.chainOf(ActionHook)) ?? []) as unknown[];
  return types.some((t) => isConstructor(t) && t.prototype instanceof CredentialAdminRule);
}

const answerOf = (result: unknown): Readonly<Record<string, unknown>> => (isStrictPlainObject(result) ? result : {});

/**
 * Runs `effect` as `authn.admin.credentials`, once a CredentialAdminRule admitted it. Without
 * one, the run throws `ActionRefused('authn.admin.credentials', 'forbidden')` and `effect` never runs. The after
 * hooks get `output(result)`, by default the result when it is a plain object and `{}` otherwise.
 */
export async function runCredentialAdmin<R>(hooks: Hooks, input: CredentialAdminInput, effect: () => Promise<R>, output: (result: R) => Readonly<Record<string, unknown>> = answerOf): Promise<R> {
  // Frozen, so the hooks get this very object and not a copy of it.
  const target = frozenCopy(input.target);
  return hooks.run(
    'authn.admin.credentials',
    { ...input, target },
    async () => {
      if (!admitted.has(target)) throw new ActionRefused('authn.admin.credentials', 'forbidden', 'no credential admin rule admitted the action');
      return effect();
    },
    { mutable: [], output },
  );
}
