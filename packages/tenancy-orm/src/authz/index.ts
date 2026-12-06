export * from './names.js';
export { tenancyAuthz } from './host.js';
// Registers AuthzTenantAccess as a TenantAccess; @spinajs/tenancy takes it when tenancy.access is unset.
export { AuthzTenantAccess } from './access.js';
export { tenantsOf } from './tenants-of.js';
// Registers TenantGuardConfinement: the authz guard accepts a load by key that TenantScopeMiddleware confined.
export { TenantGuardConfinement } from './confinement.js';
