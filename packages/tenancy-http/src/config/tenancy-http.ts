const lifecycle = (description: string) => ({ types: ['tenant'], description });

/** The permissions of the lifecycle routes of `@spinajs/tenancy-http/admin`; no role grants them by default. */
const tenancyHttp = {
  authz: {
    permissions: {
      'tenant:read': lifecycle('List the tenants'),
      'tenant:create': lifecycle('Provision a tenant'),
      'tenant:suspend': lifecycle('Suspend a tenant'),
      'tenant:resume': lifecycle('Resume a suspended tenant'),
      'tenant:migrate': lifecycle("Migrate a tenant's schema"),
      'tenant:export': lifecycle("Export a tenant's data"),
      'tenant:delete': lifecycle('Delete a tenant for good'),
    },
  },
};

export default tenancyHttp;
