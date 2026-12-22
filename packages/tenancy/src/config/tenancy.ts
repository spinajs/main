import { join, normalize, resolve } from 'path';

function dir(path: string): string[] {
  const root = process.env.WORKSPACE_ROOT_PATH ?? process.cwd();
  return [
    resolve(normalize(join(root, 'node_modules', '@spinajs', 'tenancy', 'lib', path))),
    // one up, for when the process runs from an app or build folder
    resolve(normalize(join(root, '../', 'node_modules', '@spinajs', 'tenancy', 'lib', path))),
  ];
}

// The CLI imports every file of system.dirs.cli: listing the hook's folder registers `--tenant` without an import in the app.
const tenancy = {
  system: {
    dirs: {
      cli: [...dir('cli')],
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
