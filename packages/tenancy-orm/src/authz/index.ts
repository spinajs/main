export * from './names.js';
export { tenancyAuthz } from './host.js';
// Registers AuthzTenantAccess as a TenantAccess; @spinajs/tenancy takes it when tenancy.access is unset.
export { AuthzTenantAccess } from './access.js';
export { tenantsOf } from './tenants-of.js';
export { TenantMembership } from './members.js';
// Registers TenantGuardConfinement: the authz guard accepts a load by key that TenantScopeMiddleware confined.
export { TenantGuardConfinement } from './confinement.js';
// Registers tenantParentOf as a parent source of authz-orm (every row-mode tenant @AccessResource model hangs under its
// tenant from this import on) and TenantResourceCheck, which refuses schema-mode @AccessResource models at the boot.
export { TenantResourceCheck, checkTenantResources, tenantParentOf } from './parents.js';
// Registers TenantAuthzPart as a TenantDataPart, AuthzTenantSystemScope as the TenantSystemScope and
// TenantDeletionBackendCheck, which warns at the boot unless DbAuthzAdminBackend forgets a deleted row's grants.
export { AuthzTenantSystemScope, TenantAuthzPart, TenantDeletionBackendCheck } from './lifecycle.js';
