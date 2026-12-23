import { existsSync } from 'fs';
import { join, normalize, resolve } from 'path';

export function dirWithParent(path: string, root = process.env.WORKSPACE_ROOT_PATH ?? process.cwd()) {
  const dir = resolve(normalize(join(root, 'node_modules', '@spinajs', 'authz-http', 'lib', path)));
  // one up when the app runs from its build folder; a missing guess would warn on every boot
  const parent = resolve(normalize(join(root, '../', 'node_modules', '@spinajs', 'authz-http', 'lib', path)));
  return existsSync(parent) ? [dir, parent] : [dir];
}

// authz.http values equal the schema defaults (test/config-defaults.test.ts); rateLimit is left to the schema, which
// builds its defaults from AUTHZ_HTTP_RATE_LIMITS.
const authzHttp = {
  system: {
    dirs: {
      controllers: dirWithParent('controllers'),
    },
  },
  authz: {
    http: {
      services: [],
      explainRoute: { enabled: false, permission: 'authz:explain' },
      decisionsRoute: { enabled: false, permission: 'authz:replay' },
      links: { query: 'link', header: 'X-Authz-Link', cookie: null },
      access: { domain: 'root' },
      admin: { domain: 'root', basePath: 'authz' },
      events: { maxStreamsPerPrincipal: 5 },
      unguardedRoutes: 'warn',
      webhooks: [],
    },
  },
};

export default authzHttp;
