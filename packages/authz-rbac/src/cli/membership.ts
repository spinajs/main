import type { AuthzAdminBackend } from '@spinajs/authz';

import { loadRoleIndex } from '../admin/role-index.js';
import { AdminAssignmentStore, AdminMembershipStore } from '../admin/ports.js';
import { maxSetDepthOf } from '../membership/closure.js';
import type { MembershipRow } from '../membership/closure.js';
import type { MembershipSources } from '../membership/maintenance.js';
import type { RbacStoreKind } from '../stores/defaults.js';
import { CliUsageError } from './args.js';
import { AuthzCliCommand } from './base.js';

/** What the membership commands work on; tests set it, the CLI resolves it from the command's container. */
export interface MembershipCliContext extends Omit<MembershipSources, 'now'> {
  readonly backend: AuthzAdminBackend;
}

const noStore = (port: string, kind: RbacStoreKind): CliUsageError => new CliUsageError(`no ${port} (authz.rbac.stores.${kind}): the membership commands need the RBAC DB stores`);

export const describeMembershipRow = (r: MembershipRow): string => `${r.memberKey} in ${r.setKey} depth ${r.depth}${r.expiresAt ? ` until ${r.expiresAt.toISOString()}` : ''}`;

/** Outside cli/commands: the Cli would warn on every run about a base class without `@Command`. */
export abstract class MembershipCliCommand extends AuthzCliCommand {
  public Membership?: MembershipCliContext;

  /** Call it inside `command()`: booting AuthzService registers the RBAC stores in the root container. */
  protected async membership(): Promise<MembershipCliContext> {
    if (this.Membership) return this.Membership;
    const { DbAuthzAdminBackend } = await import('../admin/db/backend.js');
    const container = this.Container;
    const assignments = await container.resolveOptional(AdminAssignmentStore);
    if (!assignments) throw noStore('AdminAssignmentStore', 'assignments');
    const memberships = await container.resolveOptional(AdminMembershipStore);
    if (!memberships) throw noStore('AdminMembershipStore', 'membership');
    return {
      roles: await loadRoleIndex(container, 'authz:membership'),
      assignments,
      memberships,
      backend: await container.resolve(DbAuthzAdminBackend),
      maxDepth: await maxSetDepthOf(container),
    };
  }
}
