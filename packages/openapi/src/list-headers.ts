import type { RouteEntry } from '@spinajs/manifest';
import type { OpenAPIV3_1 } from 'openapi-types';

// This file repeats what PagedMiddleware of @spinajs/http documents, which is only a devDependency here;
// test/list-headers.test.ts compares them.
const HEADERS: Readonly<Record<'offset' | 'cursor', Readonly<Record<string, OpenAPIV3_1.HeaderObject>>>> = {
  offset: {
    'X-Total-Count': { description: 'Rows the list matches before paging', schema: { type: 'integer' } },
    'Content-Range': { description: '`items <first>-<last>/<total>`; `items */<total>` for a page without rows', schema: { type: 'string' } },
    Link: { description: 'RFC 8288 links to the first, previous, next and last page; only the next one when they are longer than 2048 characters', schema: { type: 'string' } },
  },
  cursor: {
    Link: { description: 'RFC 8288 link to the next page, rel="next", which can be empty; absent when no page follows', schema: { type: 'string' } },
  },
};

/** The paging headers on the 2xx responses of a `@Paged()` list. */
export function applyListHeaders(responses: OpenAPIV3_1.ResponsesObject, route: RouteEntry): void {
  if (route.pagination?.wire !== 'headers') return;
  for (const [status, response] of Object.entries(responses)) {
    if (status.startsWith('2') && !('$ref' in response)) response.headers = { ...response.headers, ...HEADERS[route.pagination.kind] };
  }
}
