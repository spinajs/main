import type { Diagnostic, RouteEntry } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';
import { guarded, reportedAt, routeName } from './inherited.js';

type Guardable = Pick<RouteEntry, 'policies' | 'access' | 'allowAnonymous' | 'public'>;

const decided = (x: Guardable) => guarded(x) || x.allowAnonymous === true || x.public !== undefined;

export const routeWithoutPolicy: DoctorRule = {
  code: 'HTTP002',
  describe: 'Every route has @Access, @Policy, @AllowAnonymous or @Public on it or on its class',
  run(manifest) {
    const out: Diagnostic[] = [];
    for (const c of manifest.controllers) {
      if (decided(c)) continue;
      for (const r of c.routes) {
        if (decided(r)) continue;
        out.push(diagnostic('HTTP002', 'error', `${routeName(c, r)} is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class.`, reportedAt(c, r)));
      }
    }
    return out;
  },
};
