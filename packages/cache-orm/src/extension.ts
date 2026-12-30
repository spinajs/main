import { CacheKeys } from '@spinajs/cache';
import { Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { SelectQueryBuilder, SelectQueryExtension } from '@spinajs/orm';
import type { QueryBuilder, QueryExtension } from '@spinajs/orm';
import { cacheMethod, refuseMergedCache } from './query.js';
import { readSet } from './read-set.js';
import type { ReadSet, ReadSetOptions } from './read-set.js';
import { readSetTags } from './read-tags.js';
import { statementKey } from './statement-key.js';

/** The read set of a select of `_Row` rows; the row type only names the builder's type parameter, which every declaration merged into the builder must. */
export type ReadSetOf<_Row> = ReadSet;

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /** The tables the select reads, and how narrowly; `opaque` when that cannot be told. Compiles the select. */
    readSet(options?: ReadSetOptions): ReadSetOf<T>;
    /** The tags a cached result of the select carries; `undefined` when its reads are opaque. Compiles the select. */
    cacheTags(options?: ReadSetOptions): string[] | undefined;
    /** The key of a cached result: the connection, the compiled statement, its bindings and the session settings in scope. */
    cacheKey(): Promise<string>;
  }
  interface SelectQueryBuilder<T> {
    readSet(options?: ReadSetOptions): ReadSetOf<T>;
    cacheTags(options?: ReadSetOptions): string[] | undefined;
    cacheKey(): Promise<string>;
  }
}

function selectOf(builder: QueryBuilder, method: string): SelectQueryBuilder {
  if (!(builder instanceof SelectQueryBuilder)) throw new InvalidOperation(`${method}() describes a select; ${builder.constructor.name} is not one`);
  return builder;
}

const methods: QueryExtension['methods'] = {
  cache: cacheMethod,

  readSet(this: QueryBuilder, options?: ReadSetOptions): ReadSet {
    return readSet(selectOf(this, 'readSet'), options);
  },

  cacheTags(this: QueryBuilder, options?: ReadSetOptions): string[] | undefined {
    return readSetTags(readSet(selectOf(this, 'cacheTags'), options));
  },

  async cacheKey(this: QueryBuilder): Promise<string> {
    const query = selectOf(this, 'cacheKey');
    const compiled = query.toDB();
    return statementKey(query.Container.resolve(CacheKeys), String(query.Driver.Options.Name), compiled, await query.Driver.Transactions.sessionSettings());
  },
};

/** `cache()`, `readSet()`, `cacheTags()` and `cacheKey()` on select builders, installed when the Orm resolves. */
@Injectable(SelectQueryExtension)
export class CacheSelectExtension extends SelectQueryExtension {
  public readonly name = 'cache-orm';
  public readonly methods = methods;

  // Context is not handed over on a merge and the merged query never reaches the result cache: the call would be lost silently.
  public onMerge(source: QueryBuilder): void {
    refuseMergedCache(source);
  }
}
