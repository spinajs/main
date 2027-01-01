import type { DecisionRequest, EvaluationContext, Principal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { isStringArray } from '@spinajs/util';

import type { RbacExtension, RbacInput } from '../model/evaluate.js';
import type { RbacModelOptions } from '../model/model.js';
import { OwnRolesTokenRolePolicy } from './policy.js';
import { TokenRoleRules, isTokenPrincipal, loadTokenRoleRules } from './rules.js';

export interface TokenRoleExtensionDeps {
  /** Replaces authz.token (for tests). Default: loaded at init from the domain's container and the Configuration it resolves. */
  readonly rules?: TokenRoleRules | (() => Promise<TokenRoleRules>);
}

export interface TokenRoleExtension extends RbacExtension {
  /** What the rules leave of the principal's `ceiling.roles`, or of `roles` without one; undefined when none of `callers` is a token or there is no rule. */
  allowedRoles(principal: Principal, roles: readonly string[], callers?: readonly (Principal | undefined)[]): readonly string[] | undefined;
}

const TOKEN_ROLE_EXTENSION = Symbol('tokenRoleExtension');

/** Whether `e` came from {@link tokenRoleExtension}; RbacModel keeps exactly one of them, last. */
export function isTokenRoleExtension(e: unknown): e is TokenRoleExtension {
  return typeof e === 'object' && e !== null && (e as { [TOKEN_ROLE_EXTENSION]?: unknown })[TOKEN_ROLE_EXTENSION] === true;
}

/**
 * Applies `authz.token` to principals that authenticated with a token:
 * their roles become `ceiling.roles` (or every role, without one) cut by the excluded roles and the
 * TokenRolePolicy, and only assignments of those roles count. The roles come from the owner's own
 * assignments, so a token is never above its owner and a role the owner lacks grants nothing.
 */
export function tokenRoleExtension(_opts: RbacModelOptions, deps: TokenRoleExtensionDeps = {}): TokenRoleExtension {
  let rules = deps.rules instanceof TokenRoleRules ? deps.rules : undefined;
  const extension: TokenRoleExtension = {
    async init(ctx) {
      if (deps.rules instanceof TokenRoleRules) rules = deps.rules;
      else if (deps.rules) rules = await deps.rules();
      else {
        // The host resolves Configuration before any model init; outside it a model init must not start loading one.
        rules = ctx.container.isResolved(Configuration)
          ? await loadTokenRoleRules((await ctx.container.resolve(Configuration)) as Configuration, ctx.container)
          : new TokenRoleRules([], new OwnRolesTokenRolePolicy());
      }
    },
    allowedRoles(principal, roles, callers = [principal]) {
      if (!rules) throw new Error('rbac: the token role rules are used before the model init ran');
      if (rules.trivial || !callers.some(isTokenPrincipal)) return undefined;
      const profile: unknown = principal.attributes?.profile;
      return rules.allowedRoles(principal, ceilingRoleList(principal) ?? roles, typeof profile === 'string' ? profile : undefined);
    },
    gather(request: DecisionRequest, _ctx: EvaluationContext, input: RbacInput): Partial<RbacInput> {
      const principal = input.request.principal;
      // Under inherit delegation the models run as the delegate and the agent is the actor.
      const allowed = extension.allowedRoles(principal, input.roles.names, [request.principal, request.actor]);
      if (allowed === undefined) return {};
      const keep = new Set(allowed);
      // Narrowed ceiling.roles holds implied contributions to the same rule as assignments.
      const narrowed: Principal = Object.freeze({ ...principal, ceiling: Object.freeze({ ...(principal.ceiling ?? {}), roles: Object.freeze(allowed) }) });
      return { assignments: input.assignments.filter((a) => keep.has(a.role)), request: { ...input.request, principal: narrowed } };
    },
  };
  Object.defineProperty(extension, TOKEN_ROLE_EXTENSION, { value: true });
  return Object.freeze(extension);
}

/** The token's roles; null counts as absent, as in the engine's ceiling reader. */
function ceilingRoleList(principal: Principal): readonly string[] | undefined {
  const roles: unknown = principal.ceiling?.roles;
  if (roles === undefined || roles === null) return undefined;
  if (!isStringArray(roles)) throw new Error(`rbac: the ceiling.roles of ${principal.type}:${principal.id} is not a list of role names`);
  return roles;
}
