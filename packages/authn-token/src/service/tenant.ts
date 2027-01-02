// The form of a tenant id in @spinajs/tenancy, which this package must not depend on.
const TENANT_ID = /^[a-z0-9_-]{1,64}$/;

/** A value of the Tenant column: a tenant id, or '*' for a token created across all tenants. */
export function isTokenTenant(value: unknown): value is string {
  return value === '*' || (typeof value === 'string' && TENANT_ID.test(value));
}
