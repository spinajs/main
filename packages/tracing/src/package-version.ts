import { createRequire } from 'node:module';

/** The version of the package.json one level above `moduleUrl` when it is `@spinajs/tracing`'s own, else 'unknown'. */
export function packageVersionNear(moduleUrl: string | URL): string {
  try {
    const pkg = createRequire(moduleUrl)('../package.json') as { name?: unknown; version?: unknown };
    if (pkg.name === '@spinajs/tracing' && typeof pkg.version === 'string') return pkg.version;
  } catch {
    // no package.json one level up, unreadable, or not JSON
  }
  return 'unknown';
}
