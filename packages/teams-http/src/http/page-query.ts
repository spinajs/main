import { MAX_PAGE_SIZE } from './request.js';

// Spread them: `@Query({ ...PAGE_QUERY })`. http-swagger rewrites the schema it gets, and the compiler reads constants
// but no function calls. Not exported: of a constant from another package the compiler sees only the type.
export const PAGE_QUERY = { type: 'integer', minimum: 0, description: 'page number from 0 (default 0)' };
export const SIZE_QUERY = { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, description: 'page size (default 50)' };
