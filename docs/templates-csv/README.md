# `@spinajs/templates-csv`

A CSV renderer for [`@spinajs/templates`](../templates/README.md). It turns a list of fields and rows into a CSV string or file with [`@json2csv/node`](https://www.npmjs.com/package/@json2csv/node). The `.csv` name you pass only selects the renderer; the columns and rows come from the model.

## Install

```sh
npm install @spinajs/templates-csv
```

It needs `@spinajs/templates` and a resolved `Configuration`, which a normal SpinaJS bootstrap provides.

## Features

| Feature | What it does |
| --- | --- |
| [Rendering CSV](01-rendering-csv.md) | Turn fields and rows into a CSV string or file; rename columns, read nested values |
| [CSV format options](02-csv-format-options.md) | Set the delimiter, line ending, header, BOM and cell formatters of every render |
| [Tabular export](04-tabular-export.md) | Stream many rows to a file or a reply, with formulas escaped |
| [Extending the renderer](03-csv-renderer-service.md) | Write a subclass for TSV, mask rows before an export, or replace the `.csv` renderer |
| [Recipes](recipes/README.md) | Step-by-step guides: a query result as a CSV download, exports that open in Excel |

## Quick start

```ts sample
import '@spinajs/templates-csv';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import { IJsonToCsvOptions } from '@spinajs/templates-csv';

interface Order {
  id: number;
  customer: string;
  total: number;
}

async function exportOrders(orders: Order[]): Promise<string> {
  const templates = await DI.resolve(Templates);

  const model: IJsonToCsvOptions = {
    fields: ['id', 'customer', 'total'],
    data: orders,
  };

  // The `.csv` extension picks the Csv renderer; no file named orders.csv is read.
  return templates.render('orders.csv', model);
}

void exportOrders([{ id: 1, customer: 'ACME', total: 120.5 }]).then((csv) => console.log(csv));
// "id","customer","total"
// 1,"ACME",120.5
```

## Not in this package

It does not read template files. A render through `Templates` does not stream: the whole CSV is built in memory and returned as one string, or written to a file in one go. [Tabular export](04-tabular-export.md) streams.

## Extension points at a glance

| Extension point | DI token and lifetime | Default | Page |
| --- | --- | --- | --- |
| The `.csv` / `csv` renderer | `TemplateRenderer` (and `Csv`), singleton, registered by `@Injectable(TemplateRenderer)` when the package is imported | `Csv` | [Extending the renderer](03-csv-renderer-service.md#replace-the-csv-renderer) |
| Another delimited format | Your `Csv` subclass under `TemplateRenderer`, own `Type` and `Extension` | none | [Extending the renderer](03-csv-renderer-service.md#add-a-tsv-renderer) |
| Row pre-processing | `Csv.render()` override in a subclass | rows passed as given | [Extending the renderer](03-csv-renderer-service.md#mask-personal-data-before-every-export) |
| The `text/csv` tabular renderer | `TabularRenderer` (and `CsvTabularRenderer`), singleton, registered by `@Injectable(TabularRenderer)` when the package is imported | `CsvTabularRenderer` | [Tabular export](04-tabular-export.md) |
| Format options | `Csv.Options`, read from `templates.csv` on every render | json2csv defaults | [CSV format options](02-csv-format-options.md) |
| Cell and header formatting | `templates.csv.formatters`, `templates.csv.transforms` | json2csv formatters | [CSV format options](02-csv-format-options.md#formatters-and-transforms) |

## Related packages

- [`@spinajs/templates`](../templates/README.md): `Templates`, `TemplateRenderer` and renderer selection by extension or type.
- [`@spinajs/configuration`](../configuration/README.md): where the `templates.csv` section comes from.
- [`@spinajs/di`](../di/README.md): `@Injectable(Base)`, list injection and `DI.register().as()`, used to add or replace renderers.
- [`@spinajs/log`](../log/README.md): the `template.render` / `template.compile` perf spans.
