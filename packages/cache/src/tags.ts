// Keys and values arrive as tag text: @spinajs/cache-orm renders them (rowTagKey, tagValue), so that the read side
// and the write side name the same tag; this package does not know column semantics.

/** A lookup by primary key. */
export const rowTag = (table: string, key: string): string => `row:${table}:${key}`;

/** A statement confined to one value of a partition column. */
export const partTag = (table: string, column: string, value: string): string => `part:${table}:${column}=${value}`;

/** Every other statement on the table. */
export const anyTag = (table: string): string => `any:${table}`;

/** Carried by every row and partition entry; bumped by a write whose rows are not known. */
export const bulkTag = (table: string): string => `bulk:${table}`;
