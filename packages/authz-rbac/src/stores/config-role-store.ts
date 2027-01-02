import { createHash } from 'node:crypto';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { frozenCopy, stableStringify } from '@spinajs/util';

import { RoleStore } from '../contracts.js';
import type { GrantDef, LadderDef, RoleDef } from '../contracts.js';

/** One `authz.rbac.roles.<name>` entry as configured; AUTHZ_RBAC_CONFIGURATION_SCHEMA checks it. */
interface RoleEntry extends Partial<Omit<RoleDef, 'name' | 'grants' | 'source'>> {
  readonly grants?: readonly (string | GrantDef)[];
  readonly revoke?: readonly string[];
}

type LadderEntry = Omit<LadderDef, 'name'>;

/**
 * `revoke` removes, after the configuration merged every fragment, each grant of this role whose permission equals a
 * listed string exactly (no globs); a string grant counts, as it reads `{ permission }`. Inherited grants are untouched.
 */
function role([name, entry]: [string, RoleEntry]): RoleDef {
  const { revoke = [], grants = [], extends: parents = [], assignable = true, ...rest } = entry;
  const revoked = new Set(revoke);
  return {
    name,
    ...rest,
    extends: parents,
    grants: grants.map((g) => (typeof g === 'string' ? { permission: g } : g)).filter((g) => !revoked.has(g.permission)),
    assignable,
    source: 'config',
  };
}

/**
 * Roles and ladders from `authz.rbac.roles` and `authz.rbac.ladders`. AUTHZ_RBAC_CONFIGURATION_SCHEMA checks their
 * shape at boot and on every `Configuration.set`; the `extends` graph, unknown roles, ladders and permissions are the
 * model's compile step.
 *
 * Registered by class name only: AuthzAdmin reads every `RoleStore` a domain registers, so one
 * registered as `RoleStore` at import would join every domain.
 */
@Injectable()
export class ConfigRoleStore extends RoleStore {
  readonly name = 'ConfigRoleStore';

  @Config('authz.rbac.roles')
  protected Roles: Readonly<Record<string, RoleEntry>>;

  @Config('authz.rbac.ladders')
  protected Ladders: Readonly<Record<string, LadderEntry>>;

  async load(): Promise<{ roles: readonly RoleDef[]; ladders: readonly LadderDef[] }> {
    return frozenCopy({
      roles: Object.entries(this.Roles).map(role),
      ladders: Object.entries(this.Ladders).map(([name, ladder]) => ({ name, ...ladder })),
    });
  }

  async version(): Promise<string> {
    return createHash('sha256')
      .update(stableStringify({ roles: this.Roles, ladders: this.Ladders }))
      .digest('hex');
  }
}
