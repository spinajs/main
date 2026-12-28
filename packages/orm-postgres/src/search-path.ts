import type { IDriverOptions } from '@spinajs/orm';

/** `Options` of a PostgreSQL connection entry. */
export interface IPostgresDriverOptions {
  /**
   * The session's `search_path`: one schema, or several in lookup order. Unset: the server's default, and `public`
   * where a table is looked up.
   */
  Schema?: string | string[];
  /** `false`: a statement that got no answer from the server is not cancelled there. Default: `true`. */
  CancelAbandonedStatements?: boolean;
}

function schemaOption(options: Pick<IDriverOptions, 'Options'>): unknown {
  const extra: unknown = options.Options;
  return extra !== null && typeof extra === 'object' ? Reflect.get(extra, 'Schema') : undefined;
}

/** The configured search path, in order; `undefined` when the connection names no schema. */
export function searchPathOf(options: Pick<IDriverOptions, 'Options'>): string[] | undefined {
  const schema = schemaOption(options);
  if (typeof schema === 'string') {
    return schema === '' ? undefined : [schema];
  }

  const path = Array.isArray(schema) ? schema.filter((name): name is string => typeof name === 'string' && name !== '') : [];
  return path.length === 0 ? undefined : path;
}

/** Whether the connection names its schemas as a list: its tables are then found through the path, never by a qualifier. */
export function hasSearchPathList(options: Pick<IDriverOptions, 'Options'>): boolean {
  return Array.isArray(schemaOption(options));
}
