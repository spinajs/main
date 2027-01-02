# `@spinajs/templates-xlsx`

Renders Excel `.xlsx` templates to `.xlsx` files, and streams rows as a workbook without a template. You call the template engine through the `Templates` facade like any other. Cell placeholders and loops come from [`xlsx-renderer`](https://www.npmjs.com/package/xlsx-renderer), the workbook I/O from [`exceljs`](https://www.npmjs.com/package/exceljs).

## Install

```sh
npm install @spinajs/templates-xlsx
```

## Features

| Feature | What it does |
| --- | --- |
| [Rendering XLSX files](01-rendering-xlsx-files.md) | Fill an Excel template with a model and write the result to a new `.xlsx` file |
| [Tabular export](03-tabular-export.md) | Stream many rows as a spreadsheet, without a template |
| [Extending the renderer](02-custom-xlsx-renderer.md) | Write a subclass to report progress, return the workbook or add cell commands |
| [Recipes](recipes/README.md) | Step-by-step guides: a download with live totals, a workbook with one sheet per group |

## Quick start

Import the package once so its `@Injectable(TemplateRenderer)` decorator runs, then render through `Templates`:

```ts sample
import '@spinajs/templates-xlsx';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

export async function exportMonthlySales(month: string, rows: { region: string; total: number }[]): Promise<string> {
  const templates = await DI.resolve(Templates);
  const output = `./exports/sales-${month}.xlsx`;

  await templates.renderToFile('./templates/sales-report.xlsx', { month, rows }, output);

  return output;
}
```

## Not in this package

It does not render a template to memory: `render()` and `compile()` reject with `NotSupported`; only `renderToFile()` and `compileToFile()` work. It does not cache templates, and it ignores `language` and `onProgress`. [Extending the renderer](02-custom-xlsx-renderer.md#report-progress) shows how to add progress reporting.

## Extension points at a glance

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| XLSX engine | `TemplateRenderer` (list element) and `XlsxRenderer`, singleton; registered by `@Injectable(TemplateRenderer)` when the module is imported | `XlsxRenderer` | none shipped | `DI.register(MyRenderer).as(XlsxRenderer)`, before the first `DI.resolve(Templates)`; see [02](02-custom-xlsx-renderer.md) |
| Tabular renderer | `TabularRenderer` (list element) and `XlsxTabularRenderer`, singleton; registered by `@Injectable(TabularRenderer)` when the module is imported | `XlsxTabularRenderer` | none shipped | `DI.register(MyRenderer).as(XlsxTabularRenderer)`; see [03](03-tabular-export.md) |
| Cell command set | not in DI; `new Renderer()` from `xlsx-renderer` inside `renderToFile()` | `xlsx-renderer`'s default `CellTemplatePool` | your `CellTemplatePool` subclass | override `renderToFile()` and pass the pool to `new Renderer(pool)`; see [02](02-custom-xlsx-renderer.md#add-a-custom-cell-command) |

## Related packages

- [`@spinajs/templates`](../templates/README.md): the `Templates` facade, the `TemplateRenderer` base class and `IRenderOptions`.
- [`@spinajs/di`](../di/README.md): how `@Injectable(Base)` plugins land in a list, see [Multiple implementations](../di/06-multiple-implementations.md).
- [`@spinajs/exceptions`](../exceptions/README.md): `IOFail` and `NotSupported`, the errors this renderer throws.
- [`@spinajs/log`](../log/README.md): the `renderer` logger the engine traces to.
