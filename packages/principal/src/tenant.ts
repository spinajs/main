/**
 * The tenant scope the running code is in, for a record that is bound to it: a session, a token, an audit entry.
 * `@spinajs/tenancy` registers the implementation; without it nothing is bound to a tenant.
 */
export abstract class TenantContext {
  /** The tenant id, `'*'` across all tenants, `undefined` outside every scope. */
  public abstract current(): string | undefined;
}
