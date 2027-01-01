# Tabular renderers

`TabularRenderer` writes rows as one table to a stream, for one media type. Subclass it when the output is a table, has no template and can be too large for one string.

A [`TemplateRenderer`](06-custom-renderers.md) returns a string or writes a file. This package ships no `TabularRenderer`; [`@spinajs/templates-csv`](../templates-csv/04-tabular-export.md) has one for `text/csv`.

## How it works

1. `@Injectable(TabularRenderer)` runs when your module is imported and registers your class under `TabularRenderer`.
2. The caller resolves the renderers as a list, or as a map by `MediaType`, and picks one. `Templates` does not use them.
3. The caller passes the columns, the rows and an open `Writable` to `renderRows(columns, rows, out)`. `ExportResponse` of `@spinajs/http` is such a caller: it sends the table as a download, in the type the `Accept` header asks for.
4. `renderRows()` reads the rows one at a time, takes each cell with `this.cell(column, row)`, writes the table and ends `out`.

## Contract

| Member | Kind | Meaning |
| --- | --- | --- |
| `MediaType` | abstract getter | Media type of the output, such as `text/csv` |
| `Extension` | abstract getter | File extension with the dot, such as `.csv` |
| `renderRows(columns, rows, out)` | abstract | Writes a header row and one row per item of `rows`, an `AsyncIterable` of plain objects. Resolves once `out` has finished |
| `cell(column, row)` | protected | The value of one cell: `column.value(row)`, or `row[column.key]` without a `value` |

A column is an `ITabularColumn`:

| Field | Type | Meaning |
| --- | --- | --- |
| `key` | `string` | Property of the row. It is taken literally: `customer.name` is a property with a dot in its name, not a path |
| `label` | `string`, optional | Header of the column; without it the header is `key` |
| `value` | `(row) => unknown`, optional | Computes the cell instead of reading `key` |

## Important behaviour

- When reading a row or writing fails, `renderRows()` rejects and `out` is destroyed with the error. Bytes already sent stay sent, so do not write to `out` afterwards. `pipeline()` of `node:stream/promises` gives you both.
- `renderRows()` ends `out`. It cannot write two tables to one stream.
- A renderer gets raw values. It decides how a `Date`, an object or `null` looks, and it escapes what its format needs.
- The list of renderers is built once: import every renderer before the first resolve. See [Multiple implementations](../di/06-multiple-implementations.md).

## Examples

### Tab-separated export of a large table

```ts sample
import { createWriteStream } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DI, Injectable } from '@spinajs/di';
import { ITabularColumn, TabularRenderer } from '@spinajs/templates';

type Row = Readonly<Record<string, unknown>>;

@Injectable(TabularRenderer)
export class TsvTabularRenderer extends TabularRenderer {
  public get MediaType() {
    return 'text/tab-separated-values';
  }

  public get Extension() {
    return '.tsv';
  }

  public async renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>, out: Writable): Promise<void> {
    await pipeline(Readable.from(this.lines(columns, rows)), out);
  }

  private async *lines(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>) {
    yield this.line(columns.map((column) => column.label ?? column.key));
    for await (const row of rows) {
      yield this.line(columns.map((column) => this.cell(column, row)));
    }
  }

  private line(cells: unknown[]): string {
    // a tab or a line break inside a cell would start a new cell or row
    return cells.map((cell) => String(cell ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t') + '\n';
  }
}

export async function exportOrders(orders: AsyncIterable<Row>): Promise<void> {
  const renderer = await DI.resolve(TsvTabularRenderer);

  await renderer.renderRows(
    [{ key: 'Number', label: 'Order' }, { key: 'Total' }, { key: 'Paid', value: (row) => (row.PaidAt ? 'yes' : 'no') }],
    orders,
    createWriteStream('./orders.tsv'),
  );
}
```

## Related

- [Custom renderers](06-custom-renderers.md): a string or a file from a template or a model.
- [Exports through `Accept`](../http/10-responses.md#exports-through-accept): the same list route as JSON or as a file.
- [Multiple implementations](../di/06-multiple-implementations.md): inject the renderers as a list or a map.
