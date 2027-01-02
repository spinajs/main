# Tabular export

`CsvTabularRenderer` writes rows as CSV to a stream, row by row, so the file is never held in memory. Use it for exports of many rows, or for rows that come from a database cursor. It implements [`TabularRenderer`](../templates/10-tabular-renderers.md) for `text/csv`.

## How it works

1. Importing `@spinajs/templates-csv` registers `CsvTabularRenderer` under `TabularRenderer`.
2. You pass the columns, an `AsyncIterable` of rows and an open stream to `renderRows(columns, rows, out)`.
3. It builds the json2csv options from `templates.csv`, as `Csv` does, with formula escaping always on.
4. It reads the cells of each row and pipes the CSV text to `out`. The next row is read when `out` has room for it.
5. The promise resolves once `out` has finished. When reading a row or writing fails, it rejects and `out` is destroyed.

## Differences from `Csv`

[`Csv`](01-rendering-csv.md) and `CsvTabularRenderer` share the [format options](02-csv-format-options.md). These differ:

| | `Csv` | `CsvTabularRenderer` |
| --- | --- | --- |
| Called through | `Templates` | `DI.resolve(CsvTabularRenderer)`, or a list of `TabularRenderer` |
| Output | One string, or a file | A stream |
| Formula escaping | With `templates.csv.escapeFormulas: true` | Always, whatever the option says |
| Column `customer.name` | A path into the row | A property with a dot in its name |
| Row of empty cells | Left out, unless `includeEmptyRows` is `true` | Kept as a line |
| `templates.csv.transforms`, `templates.csv.ndjson` | Applied | Ignored |

## Cells

| Value | Written as |
| --- | --- |
| Text | Quoted; with a `'` in front when a spreadsheet would run it as a [formula](02-csv-format-options.md#formula-escaping) |
| `number`, `boolean`, `bigint` | Bare |
| `Date`, luxon `DateTime` | ISO 8601 text |
| Another object with `toJSON()` | The result of `toJSON()` |
| Another object, an array | JSON text |
| `null`, `undefined`, a missing property | `templates.csv.defaultValue`, else an empty cell |

## Important behaviour

- The file has no BOM by default. Set `templates.csv.withBOM` to `true` when people open the files in Excel; it applies to `Csv` too.
- `templates.csv.eol` defaults to the line ending of the host. No line break follows the last row.
- Escaping also changes harmless text, such as `+48 123 456`. A program that reads the file sees the `'`.
- Escaping is done by the `string` formatter. Your own `header`, `object`, `symbol` or `number` formatter in `templates.csv.formatters` replaces the one that escapes: [escape there yourself](02-csv-format-options.md#formula-escaping).
- An export without rows is the header alone.
- A row is a plain object. Map an ORM model to one first, for example with `dehydrate()`.
- For a download, set `Content-Type` and `Content-Disposition` on the HTTP response, then pass the response as `out`. Once the first bytes are sent, an error can only cut the download off.

## Examples

### Export orders to a file

```ts sample
import { createWriteStream } from 'node:fs';
import { DI } from '@spinajs/di';
import { CsvTabularRenderer } from '@spinajs/templates-csv';

interface Order {
  Number: string;
  CustomerName: string;
  Total: number;
  [column: string]: unknown;
}

export async function exportOrders(orders: AsyncIterable<Order>, path: string): Promise<void> {
  const csv = await DI.resolve(CsvTabularRenderer);

  await csv.renderRows(
    [{ key: 'Number', label: 'Order' }, { key: 'CustomerName', label: 'Customer' }, { key: 'Total' }],
    orders,
    createWriteStream(path),
  );
}
```

## Related

- [Tabular renderers](../templates/10-tabular-renderers.md): the contract, its failure rules and how to write your own.
- [CSV format options](02-csv-format-options.md): delimiter, line ending, BOM and formatters.
- [Tabular export of `@spinajs/templates-xlsx`](../templates-xlsx/03-tabular-export.md): the same rows as a spreadsheet.
