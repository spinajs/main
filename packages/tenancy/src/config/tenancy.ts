import { packageLibDirs } from '@spinajs/util';

// The CLI imports every file of system.dirs.cli: listing the hook's folder registers `--tenant` without an import in the app.
const tenancy = {
  system: {
    dirs: {
      cli: [...packageLibDirs('tenancy', 'cli')],
    },
  },
  // tenancy.access is left out: unset, it picks AuthzTenantAccess when that is registered.
  tenancy: {
    registry: 'ConfigTenantRegistry',
    registryCacheMs: 5000,
    config: {
      overridable: [],
    },
    tenants: [],
    http: {
      resolvers: ['domain', 'subdomain', 'path', 'header', 'principal', 'session'],
      header: 'x-tenant',
      unknownTenant: 404,
      baseDomains: [],
      pathParam: 'tenant',
      principalAttribute: 'tenant',
      sessionKey: 'tenant',
    },
  },
};

export default tenancy;
