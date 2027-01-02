import { AuthorizationModel, AuthzContributor, AuthzService, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { AuthzAdmin, AuthzCommand } from '@spinajs/authz';
import { AdminAssignmentStore, AssignmentStore, ConfigRoleStore, DbAssignmentStore, RbacContributor, RbacModel, RbacService, RoleStore } from '@spinajs/authz-rbac';
import { Container, DI, Inject, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AddressVerificationService, PasswordResetService, PasswordService } from '@spinajs/authn/contracts';
import { User } from '@spinajs/users';

import { TestAddressVerificationService, TestPasswordResetService, TestPasswordService } from './password-service.js';

/** One RbacModel per DI cache lifetime, shared by the model and its contributor registrations. */
@Singleton()
@Inject(Container)
class UsersHttpTestRbac {
  public readonly model: RbacModel;

  constructor(container: IContainer) {
    this.model = new RbacModel({ roles: container.resolve(RoleStore) as RoleStore, assignments: container.resolve(AssignmentStore) as AssignmentStore });
  }
}

let registered = false;

/**
 * A real root authz host over the test database: roles from `authz.rbac.roles`, assignments in
 * `authz_assignment`, `AuthzAdmin` on `DbAuthzAdminBackend` with `DefaultAdminGuard`, an `RbacService`, and the test
 * `PasswordService`. Registered once per process; a reset of the owned root cache (owned-cache.ts) makes the next resolve boot a fresh
 * root service on the fresh database.
 */
export function registerAuthzHost(): void {
  if (registered) {
    return;
  }
  registered = true;

  DI.register(ConfigRoleStore).as(RoleStore);
  DI.register(DbAssignmentStore).as(AssignmentStore);
  DI.register(DbAssignmentStore).as(AdminAssignmentStore);
  // Named, so the test app's authz.models can list it.
  const UsersHttpTestRbacModel = (c: IContainer) => (c.resolve(UsersHttpTestRbac) as UsersHttpTestRbac).model;
  DI.register(UsersHttpTestRbacModel).as(AuthorizationModel);
  DI.register((c: IContainer) => new RbacContributor((c.resolve(UsersHttpTestRbac) as UsersHttpTestRbac).model)).as(AuthzContributor);
  // As an RbacModel built by DI gives an app; users' credential admin and impersonation guards read it.
  DI.register((c: IContainer) => new RbacService((c.resolve(UsersHttpTestRbac) as UsersHttpTestRbac).model)).as(RbacService);
  DI.register(TestPasswordService).as(PasswordService);
  DI.register(TestPasswordResetService).as(PasswordResetService);
  DI.register(TestAddressVerificationService).as(AddressVerificationService);
}

export async function rootAuthz(): Promise<AuthzService> {
  return (await DI.resolve(AuthzService)) as AuthzService;
}

export async function rootAdmin(): Promise<AuthzAdmin> {
  return (await rootAuthz()).admin();
}

/** Grants each role to `user:<uuid>` at GLOBAL as SYSTEM. */
export async function seedRoles(uuid: string, roles: readonly string[]): Promise<void> {
  const commands: AuthzCommand[] = roles.map((role) => ({ kind: 'assignment.grant', subject: { type: 'user', id: uuid }, role, scope: GLOBAL }));
  const results = await (await rootAdmin()).execute(SYSTEM, commands, { reason: 'test seed' });
  const failed = results.find((r) => !r.ok);
  if (failed && !failed.ok) {
    throw new Error(`seed of ${roles.join(', ')} for ${uuid} failed: ${failed.error.code} ${failed.error.message}`);
  }
}

/** Revokes the GLOBAL assignments of `roles` from `user:<uuid>` as SYSTEM. */
export async function unseedRoles(uuid: string, roles: readonly string[]): Promise<void> {
  const commands: AuthzCommand[] = roles.map((role) => ({ kind: 'assignment.revokeWhere', subject: { type: 'user', id: uuid }, role, scope: GLOBAL }));
  await (await rootAdmin()).execute(SYSTEM, commands, { reason: 'test seed' });
}

/** Live GLOBAL roles of user `uuid`. */
export async function globalRolesOf(uuid: string): Promise<string[]> {
  return (await User.query().withDeleted().whereUuid(uuid).firstOrFail()).globalRoles();
}

/** One role per live GLOBAL assignment row of `user:<uuid>`, duplicates kept: for checks that a write left one row. */
export async function globalAssignmentRoles(uuid: string): Promise<string[]> {
  const store = await DI.resolve(AssignmentStore);
  const rows = await store.forSubjects([{ type: 'user', id: uuid }], new Date());
  return rows.filter((a) => a.scope.type === GLOBAL.type).map((a) => a.role);
}
