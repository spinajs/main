// `@spinajs/authz-orm/entries`: the registry's reads without what the main entry registers at import (the adapter,
// the ancestor migration, the query middleware, the write observers and the contributor).
export { classesOf, entryOf, registeredTypes, typesAbove } from './registry.js';
export type { ParentEntry, ResourceEntry } from './registry.js';
