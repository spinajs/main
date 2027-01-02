import type { Diagnostic, RoutePagination } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';
import { reportedAt, routeName } from './inherited.js';

const EXPECTED: Record<RoutePagination['kind'], string> = { offset: 'page', cursor: 'cursor or after' };

export const pageWithoutParam: DoctorRule = {
  code: 'HTTP007',
  describe: 'A route that returns Page<T> or CursorPage<T> has a page parameter, and so has a @Paged cursor list',
  run(manifest) {
    // A page the build could not mark (inside a union) has no `pagination` to read here, so the build reported it.
    const out: Diagnostic[] = manifest.diagnostics.filter((d) => d.code === 'HTTP007');
    for (const c of manifest.controllers) {
      for (const r of c.routes) {
        if (!r.pagination || r.pagination.param) continue;
        // By design: such a list is as often paged by `offset`, or by an argument of the app's own that the build cannot read.
        if (r.pagination.wire === 'headers' && r.pagination.kind === 'offset') continue;
        const message = `${routeName(c, r)} returns a page but has no page parameter (${EXPECTED[r.pagination.kind]}): the generated client gets no infinite query for it.`;
        out.push(diagnostic('HTTP007', 'warning', message, reportedAt(c, r)));
      }
    }
    return out;
  },
};
