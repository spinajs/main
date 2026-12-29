# Extending the renderer

`Csv` is an ordinary `TemplateRenderer` in DI. Subclass it to add another delimited format or to pre-process rows, or put your own `TemplateRenderer` in its place. `Templates` finds every renderer through DI, so callers keep using `render('x.csv', ...)` or `compile(x, 'csv', ...)` unchanged.

## How it works

1. Importing `@spinajs/templates-csv` runs `@Injectable(TemplateRenderer)` on `Csv`. That calls `DI.register(Csv).as(TemplateRenderer)` and `DI.register(Csv).asSelf()`.
2. `Csv` has no lifetime decorator, so it is a singleton: one instance in the container that registered it.
3. When `Templates` is resolved, `@Autoinject(TemplateRenderer) Renderers` injects every registered `TemplateRenderer` (`Array.ofType(TemplateRenderer)`), `Csv` among them.
4. On each call `Templates` takes the **first** renderer in that list whose `Extension` equals the template's extension (`render`, `renderToFile`) or whose `Type` equals the requested type (`compile`, `compileToFile`).
5. The chosen renderer's `render()` or `renderToFile()` runs; see [Rendering CSV](01-rendering-csv.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| CSV renderer | `TemplateRenderer` (list element) and `Csv`; singleton; registered by `@Injectable(TemplateRenderer)` at import | `Csv` (`Type` `csv`, `Extension` `.csv`) | none shipped | Replace: `DI.register(MyCsv).as(Csv)` before `Templates` is first resolved; it puts your `TemplateRenderer` in the place of `Csv`. Extend: subclass `Csv` |
| Another delimited format | `TemplateRenderer`, your class, singleton | none | TSV, Excel CSV, pipe-separated | `@Injectable(TemplateRenderer)` on a `Csv` subclass with its own `Type`, `Extension` and `@Config` path |
| Format options | `Csv.Options`, `@Config('templates.csv')` getter | `templates.csv` | another config path | Redeclare `Options` in a subclass with your own `@Config(path)`, and give the section its defaults in a schema ([example](#add-a-tsv-renderer)) |

### Overridable members of `Csv`

| Member | Visibility | Default | Override to |
| --- | --- | --- | --- |
| `Type` | public getter | `'csv'` | name the renderer for `compile(template, type, ...)` |
| `Extension` | public getter | `'.csv'` | match another file extension in `render(template, ...)`; also the `ServiceName` |
| `Options` | protected, `@Config('templates.csv')` | the config section | read another section or add defaults |
| `Log` | protected, from `TemplateRenderer` | logger `renderer` | redeclare with `@Logger('<name>')` for a separate log channel |
| `render(template, model, language?)` | public | validate, build `AsyncParser`, return the CSV | shape `model.data` before `super.render()`, post-process the string |
| `renderToFile(template, model, filePath, language?)` | public, from `TemplateRenderer` | `render()`, create parent dirs, write UTF-8 | write elsewhere (fs provider, stream) |

`renderToFile()` calls `this.render()`, so a `render()` override applies to both.

Members inherited from `TemplateRenderer` that `Csv` does not use: `withCache()`, `resolveContent()`, `resolveLocalPath()`, `changeToken()` and the `templates.cache.mode` setting. A renderer that reads real template files uses them; see [`@spinajs/templates`](../templates/README.md).

### Add a TSV renderer

Subclass `Csv`, give it its own `Type` and `Extension`, and point `Options` at its own section. A schema gives each key its default, so an app that sets only `templates.tsv.withBOM` keeps the tab. `Csv` keeps serving `.csv`.

```ts sample
import '@spinajs/templates-csv';
import { Config, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { Csv } from '@spinajs/templates-csv';

const TSV_SCHEMA = {
  $id: 'app/templates.tsv.configuration.schema.json',
  $configurationModule: 'templates.tsv',
  type: 'object',
  properties: {
    delimiter: { type: 'string', default: '\t' },
    eol: { type: 'string', default: '\n' },
  },
};
registerConfigurationSchemaAtImport(TSV_SCHEMA);

@Injectable(TemplateRenderer)
export class Tsv extends Csv {
  @Config('templates.tsv')
  protected Options: Record<string, unknown>;

  public get Type() {
    return 'tsv';
  }

  public get Extension() {
    return '.tsv';
  }
}

async function exportStock(): Promise<string> {
  const templates = await DI.resolve(Templates);

  // '.tsv' selects Tsv; '.csv' would still select Csv.
  return templates.render('stock.tsv', {
    fields: ['sku', 'warehouse', 'qty'],
    data: [{ sku: 'A-1', warehouse: 'WRO', qty: 12 }],
  });
}

void exportStock().then((tsv) => console.log(tsv));
// "sku"	"warehouse"	"qty"
// "A-1"	"WRO"	12
```

### A renderer reachable only by type

`compile()` and `compileToFile()` look renderers up by `Type`, so a second CSV dialect can sit beside `Csv` without a file extension of its own. Give it an `Extension` no template name uses.

```ts sample
import '@spinajs/templates-csv';
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { Csv } from '@spinajs/templates-csv';

@Injectable(TemplateRenderer)
export class ExcelCsv extends Csv {
  @Config('templates.excelCsv')
  protected Options: Record<string, unknown>;

  public get Type() {
    return 'excel-csv';
  }

  public get Extension() {
    return '.excel-csv';
  }
}

async function payrollForAccounting(rows: { employee: string; gross: number }[]): Promise<void> {
  const templates = await DI.resolve(Templates);

  // The file is still named .csv; the type picks ExcelCsv, not Csv.
  await templates.compileToFile('payroll', 'excel-csv', { fields: ['employee', 'gross'], data: rows }, 'exports/payroll-2026-10.csv');
}

void payrollForAccounting([{ employee: 'Anna Nowak', gross: 8450.5 }]);
```

Register a schema for `templates.excelCsv` like the TSV one, with the defaults `;`, `\r\n` and `withBOM: true`. A schema default cannot hold a function, so the decimal comma goes into the config file:

```ts title="config/templates.ts"
export default {
  templates: {
    excelCsv: { formatters: { number: (value: number) => `${value}`.replace('.', ',') } },
  },
};
```

### Mask personal data before every export

Override `render()` to shape the rows, then call `super.render()`. Replace `Csv` with the subclass so every `.csv` render goes through it.

```ts sample
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import { Csv, IJsonToCsvOptions } from '@spinajs/templates-csv';

const PERSONAL_FIELDS = ['email', 'phone', 'pesel'];

function mask(value: unknown): unknown {
  return typeof value === 'string' && value.length > 2 ? `${value.slice(0, 2)}***` : value;
}

export class MaskingCsv extends Csv {
  public async render(template: string, model: IJsonToCsvOptions, language?: string): Promise<string> {
    if (!Array.isArray(model?.data)) {
      return super.render(template, model, language);
    }

    const data = (model.data as Record<string, unknown>[]).map((row) => {
      const masked = { ...row };
      for (const field of PERSONAL_FIELDS) {
        if (field in masked) {
          masked[field] = mask(masked[field]);
        }
      }
      return masked;
    });

    return super.render(template, { ...model, data }, language);
  }
}

// Takes the place of Csv for '.csv'.
DI.register(MaskingCsv).as(Csv);

async function customersExport(): Promise<string> {
  const templates = await DI.resolve(Templates);
  return templates.render('customers.csv', {
    fields: ['id', 'name', 'email'],
    data: [{ id: 1, name: 'Anna Nowak', email: 'anna@example.com' }],
  });
}

void customersExport().then((csv) => console.log(csv));
// "id","name","email"
// 1,"Anna Nowak","an***"
```

### Replace the CSV renderer

Write your own `TemplateRenderer` when json2csv does not fit, eg. to stream a large export to disk row by row instead of building one string. Implement `Type`, `Extension`, `render()` and `renderToFile()`, and register your class `.as(Csv)` before `Templates` is first resolved. This one takes field names only; it rejects the `{ label, value }` field objects that `Csv` passes to json2csv.

```ts sample
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { TemplateRenderer, Templates, ensureParentDir } from '@spinajs/templates';
import { Csv, IJsonToCsvOptions } from '@spinajs/templates-csv';

function cell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replace(/"/g, '""')}"`;
}

// Not a generator itself: a bad model must throw before the target file is opened.
function rows(model: IJsonToCsvOptions): Iterable<string> {
  const fields = model?.fields;
  if (!Array.isArray(fields) || !fields.every((f): f is string => typeof f === 'string') || !Array.isArray(model.data)) {
    throw new InvalidArgument('csv render model requires { fields: string[], data: object[] }');
  }

  return lines(fields, model.data);
}

function* lines(fields: string[], data: Record<string, unknown>[]): Generator<string> {
  yield `${fields.map(cell).join(',')}\r\n`;
  for (const row of data) {
    yield `${fields.map((f) => cell(row[f])).join(',')}\r\n`;
  }
}

export class StreamingCsv extends TemplateRenderer {
  public get Type() {
    return 'csv';
  }

  public get Extension() {
    return '.csv';
  }

  public async render(_template: string, model: IJsonToCsvOptions): Promise<string> {
    return [...rows(model)].join('');
  }

  public async renderToFile(_template: string, model: IJsonToCsvOptions, filePath: string): Promise<void> {
    const source = rows(model);

    ensureParentDir(filePath);
    await pipeline(source, createWriteStream(filePath, 'utf8'));
  }
}

// Before the first DI.resolve(Templates): Templates captures the renderer list when it is built.
DI.register(StreamingCsv).as(Csv);

async function nightlyLedger(entries: { date: string; account: string; amount: number }[]): Promise<void> {
  const templates = await DI.resolve(Templates);
  await templates.renderToFile('ledger.csv', { fields: ['date', 'account', 'amount'], data: entries }, 'exports/ledger.csv');
}

void nightlyLedger([{ date: '2026-10-16', account: '700-01', amount: -120 }]);
```

A row that cannot be written, or a full disk, rejects and leaves a partial file in place of the old one; write to a temporary name and `rename()` it when the old export must survive.

## Important behaviour

- With two renderers for one extension or type, `Templates` takes the first registered, which is `Csv`. Register a replacement `.as(Csv)`, and it takes that place.
- A registration does not change the list `Templates` already holds: register before `Templates` is first resolved.
- Give a replacement class another name. Registering a different class named `Csv` while the original is registered throws `BindException`.
- A subclass inherits the `@Config` getter of `Csv`. Redeclaring `Options` with a new `@Config` path gives the subclass its own section; `Csv` keeps `templates.csv`.
- `Extension` doubles as `ServiceName` (`IMappableService`); keep it unique among renderers.

## Best practices

- Prefer a `Csv` subclass with its own `Type` over changing `templates.csv` when the app needs two CSV dialects.
- Validate the model the way `Csv.render()` does and throw `InvalidArgument`, so callers get the same error for a bad model whichever renderer runs.
- Keep a replacement's `Type` as `csv` so `compile(x, 'csv', ...)` call sites keep working.
- Register renderers in the module that bootstraps templates, next to the import of `@spinajs/templates-csv`.

## Patterns and antipatterns

```ts
// Don't: both answer '.csv'; Csv is registered first, so MyCsv never runs
@Injectable(TemplateRenderer)
class MyCsv extends Csv {}

// Do: put it in the place of Csv
class MyCsv extends Csv {}
DI.register(MyCsv).as(Csv);
```

```ts
// Don't: same class name as the original; the decorator throws BindException
@Injectable(TemplateRenderer)
class Csv extends TemplateRenderer { /* ... */ }

// Do: a distinct name
class StreamingCsv extends TemplateRenderer { /* ... */ }
```

## Related

- [Rendering CSV](01-rendering-csv.md): the flow the renderer plugs into.
- [CSV format options](02-csv-format-options.md): the options a subclass inherits or redeclares.
- [`@spinajs/templates`](../templates/README.md): `TemplateRenderer`, `Templates` lookup, caching helpers for file-based renderers.
- [`@spinajs/di` multiple implementations](../di/06-multiple-implementations.md): list injection behind `Templates.Renderers`.
- [`@spinajs/di` registering services](../di/01-registering-services.md): `@Injectable(Base)` and `DI.register().as()`.
