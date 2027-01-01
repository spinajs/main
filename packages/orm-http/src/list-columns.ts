import { Autoinject, Injectable } from '@spinajs/di';
import type { ISelectQueryBuilder, ModelBase, SortOrder, WhereFunction } from '@spinajs/orm';
import type { IColumnFilter } from './interfaces.js';

/** A column a list can be sorted by that is no column of the model's table. */
export interface IListSortColumn {
  readonly column: string;
  apply(query: ISelectQueryBuilder<unknown>, order: SortOrder): void;
}

export interface IListColumns {
  /**
   * `filter()` checks the column and the operator of a condition. Nothing checks its value, and `value` of
   * `IColumnFilter` has no effect here: `query(operator, value)` refuses a wrong one with `InvalidArgument`.
   */
  readonly filters: readonly IColumnFilter<unknown>[];

  readonly sorts?: readonly IListSortColumn[];

  /** The condition of a list's `search` text, trimmed, ORed with the model's `@Searchable()` columns. */
  search?(text: string): WhereFunction<unknown>;

  /** Completes a batch of dehydrated rows, such as the page of a list; may add keys to the row objects, which must not be replaced: they carry the field set of their row. Not called for an empty page. */
  expandRows?(rows: Record<string, unknown>[]): Promise<void>;
}

/** Adds list columns to a model. Every registered source is asked on each request. */
export abstract class ListColumnSource {
  public abstract columns(model: typeof ModelBase): Promise<IListColumns | undefined>;
}

/** The columns the registered {@link ListColumnSource}s add to a model. */
@Injectable()
export class ListColumns {
  @Autoinject(ListColumnSource)
  protected Sources: ListColumnSource[];

  public async of(model: typeof ModelBase): Promise<IListColumns[]> {
    const answers = await Promise.all(this.Sources.map((source) => source.columns(model)));
    return answers.filter((answer) => answer !== undefined);
  }

  /** The model's `@Filterable()` columns and the added ones, for `query.filter(filters, op, columns)`. */
  public async filterColumns(model: typeof ModelBase): Promise<IColumnFilter<unknown>[]> {
    const added = await this.of(model);
    return [...model.filterColumns(), ...added.flatMap((columns) => columns.filters)];
  }
}
