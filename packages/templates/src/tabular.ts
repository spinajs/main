import type { Writable } from 'node:stream';
import { AsyncService } from '@spinajs/di';

export interface ITabularColumn {
  /** Key of the cell in a row, taken literally (a dot is no path); also the header when `label` is absent. */
  key: string;
  label?: string;
  /** Reads the cell instead of `row[key]`. */
  value?: (row: Readonly<Record<string, unknown>>) => unknown;
}

/** Writes rows as one table to a stream, for one media type. Register an implementation with `@Injectable(TabularRenderer)`. */
export abstract class TabularRenderer extends AsyncService {
  public abstract get MediaType(): string;

  /** With the leading dot, e.g. `.csv`. */
  public abstract get Extension(): string;

  /**
   * Resolves once `out` has finished. When reading a row or writing fails it rejects and `out` is destroyed with the
   * error, as `pipeline()` does; the caller must not write to `out` afterwards.
   */
  public abstract renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Readonly<Record<string, unknown>>>, out: Writable): Promise<void>;

  protected cell(column: ITabularColumn, row: Readonly<Record<string, unknown>>): unknown {
    return column.value ? column.value(row) : row[column.key];
  }
}
