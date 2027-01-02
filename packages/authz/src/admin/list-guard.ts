import type { AdminContext, AuthzCommand } from '../contracts/admin.js';

/**
 * Design §7 at write time: the model that owns the data a policy.put or rule.put changes says whether
 * every `list: true` permission stays list-filterable with it (RBAC registers one for rules, ABAC for
 * policies). Refuses by throwing; the message names the permission, the rule or policy, and why.
 * AuthzAdmin answers `not_list_filterable`, or the AuthzAdminFailure thrown; an AuthzConfigError rejects the batch.
 */
export abstract class ListSupportGuard {
  abstract checkCommand(c: AuthzCommand, ctx: AdminContext): Promise<void>;
}
