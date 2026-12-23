# JSON schema

The ORM builds two JSON schemas for every model from its reflected columns: a request schema (what a client may send) and a response schema (what a query hands back). `ModelSchemaProvider` serves both, plus the model's relations, to `@spinajs/validation` schema consumers by model class name.

## How it works

1. `Orm.resolve()` calls `reloadTableInfo()`. For every model with a known connection it reads the table columns with `driver.schema().tableInfo()` and merges them into the descriptor.
2. `reloadTableInfo()` then calls `buildModelJsonSchema(descriptor)` and stores the result on `descriptor.Schema`. It calls `buildModelJsonSchema(descriptor, 'response')` and stores that on `descriptor.ResponseSchema`.
3. `buildModelJsonSchema()` walks `descriptor.Columns`. It skips columns without a name and `@Ignore()` columns. In the response flavour it also skips `@Hidden()` properties; in the request flavour it skips `@Guarded()` columns. Each remaining column becomes one property (see the mapping below).
4. In the request flavour, every column that is neither nullable nor auto-increment is listed in `required`. The response flavour never has `required`.
5. `ModelSchemaProvider.resolve()` runs when the provider is resolved. It maps every class registered under `'__models__'` (every `@Model()` class) by class name.
6. A consumer calls `getSchema(name)` or `getResponseSchema(name)`. `ModelSchemaProvider.buildSchema()` reads the model's descriptor through the static `getModelDescriptor()`, copies the column properties and appends one property per relation.
7. It returns `undefined` for an unknown name, or when the descriptor has no schema with `properties` yet.

```mermaid
sequenceDiagram
  participant Orm
  participant Driver as OrmDriver
  participant Build as buildModelJsonSchema
  participant Provider as ModelSchemaProvider
  participant Swagger as http-swagger OpenApiBuilder
  Orm->>Driver: schema().tableInfo(table)
  Driver-->>Orm: columns
  Orm->>Build: (descriptor)
  Build-->>Orm: descriptor.Schema
  Orm->>Build: (descriptor, 'response')
  Build-->>Orm: descriptor.ResponseSchema
  Swagger->>Provider: getResponseSchema('Invoice')
  Provider-->>Swagger: columns + relations, no required
  Swagger->>Provider: getSchema('Invoice')
  Provider-->>Swagger: columns + relations + required
```

### Column mapping

The lookup key is `IColumnDescriptor.Type`, the type string the driver reflects from the database, in lower case, without a `(...)` suffix and without the `unsigned`, `signed` and `zerofill` attributes: SQLite's declared `INTEGER UNSIGNED` or `DECIMAL(10,2)` match `integer` and `decimal`.

| Column type | JSON schema |
| --- | --- |
| `tinyint`, `smallint`, `mediumint`, `int`, `integer`, `bigint`, `big int` | `{ type: 'integer' }` |
| `decimal`, `numeric`, `float`, `real`, `double`, `bit` | `{ type: 'number' }` |
| `boolean` | `{ type: 'boolean' }` |
| `date` | `{ type: 'string', format: 'date' }` |
| `datetime`, `datetime2`, `datetimeoffset`, `timestamp`, `timestamptz` | `{ type: 'string', format: 'date-time' }` |
| `json` | `{ type: 'object' }` |
| `set` | `{ type: 'array', items: { type: 'string' } }` |
| anything else | `{ type: 'string' }` |

Then, in this order:

1. Response flavour only: an entry in the driver's `OrmDriver.ResponseSchemaTypes` for the same type, compared the same way, replaces the shape above.
2. A `BooleanValueConverter` (declared with `@Bool()`, or resolved for the column) makes it `{ type: 'boolean' }`.
3. An `Int64ValueConverter` (declared with `@Int64()`) makes it `{ type: 'integer' }` for `@Int64('number')` and `{ type: 'string' }` for `'string'` and `'bigint'`.
4. A `DatetimeValueConverter` (declared with `@DateTime()`, `@CreatedAt()`, `@UpdatedAt()`, `@SoftDelete()` or `@Archived()`) makes it `{ type: 'string', format: 'date-time' }`. A `date` column keeps `format: 'date'`.
5. A string property without a datetime converter gets `maxLength` from the column's `MaxLength` when it is above `0`.
6. A column comment becomes `description`.
7. A nullable column gets `nullable: true`.

Converters match by class name along the prototype chain, so a driver subclass such as orm-sql's `IsoDatetimeValueConverter` counts. A converter declared by a decorator wins over the instance resolved for the column.

### Relation properties

`ModelSchemaProvider` adds each relation under its property name:

| Relation type | Property |
| --- | --- |
| `RelationType.One` | `{ type: 'object', description: '<TargetModel name>' }` |
| `RelationType.Many`, `RelationType.ManyToMany` | `{ type: 'array', items: { type: 'object', description: '<TargetModel name>' } }` |
| `RelationType.Query`, `RelationType.Virtual` | omitted (no `TargetModel`) |

`@spinajs/http-swagger` replaces such a `description`-tagged object with a `$ref` to the target model's component. The response schema drops relations listed in `@Hidden()`; the request schema keeps them. The request schema drops relations listed in `@Guarded()` and a `RelationType.One` relation whose foreign key is guarded; the response schema keeps them.

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `SchemaProvider` (from `@spinajs/validation`) | Resolves a type name to a JSON schema; `getResponseSchema()` for the read side | `ModelSchemaProvider`, registered with `@Injectable(SchemaProvider)` when `@spinajs/orm` loads | Register another provider with `@Injectable(SchemaProvider)`; consumers ask every provider and take the first answer |
| `OrmDriver.ResponseSchemaTypes` | Per-type shapes the driver returns differently from what it accepts; response flavour only | `{}` in `OrmDriver`. `@spinajs/orm-mysql`: `decimal`, `newdecimal`, `numeric` → `string`. `@spinajs/orm-postgres`: `decimal`, `numeric`, `bigint` → `string`, `timestamptz` → `date-time`. | Redeclare the field in a driver subclass |
| `buildModelJsonSchema(descriptor, kind?)` | Builds one flavour from a descriptor; `kind: ModelSchemaKind` is `'request'` (default) or `'response'` | — | Call it directly for tooling; the stored results come from `Orm` |
| `columnToSchema(col, overrides?, declaredConverter?, declaredOptions?)` | Builds the property of one `IColumnDescriptor` by the [column mapping](#column-mapping) and returns it as `IColumnJsonSchema`. `overrides` are per-type shapes that win over the table, keyed by type in any case; `declaredConverter` and `declaredOptions` are the `Class` and `Options` of the column's `descriptor.Converters` entry | — | Call it for one column; `@spinajs/orm-http` types filter values with it |
| `normalizeSqlType(type)` | Returns a reflected column type in the spelling the mapping compares: lower case, without a `(...)` size, without `unsigned`, `signed` and `zerofill` | — | Call it before you compare `IColumnDescriptor.Type` with a type list of your own |

`IColumnJsonSchema` has the optional keys `type`, `format`, `maxLength`, `description`, `nullable`, `items` (an `IColumnJsonSchema`) and `enum`, and accepts any other keyword.

| `normalizeSqlType()` input | Result |
| --- | --- |
| `INTEGER`, `INTEGER UNSIGNED` | `integer` |
| `int(11) unsigned zerofill` | `int` |
| `BIGINT(20)`, `BIGINT SIGNED` | `bigint` |
| `UNSIGNED BIG INT` | `big int` |
| `DECIMAL(10,2)`, `decimal(10, 2) unsigned` | `decimal` |
| `DOUBLE PRECISION` | `double precision` |
| `VARCHAR(64)` | `varchar` |

```ts
// A driver whose client library returns DECIMAL as a string: tell the response schema so
export class LedgerDriver extends SqlDriver {
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {
    decimal: { type: 'string' },
  };
}
```

`ModelSchemaProvider` members:

| Member | Returns |
| --- | --- |
| `resolve(): void` | Builds the name → model class map from `'__models__'`. |
| `getSchema(typeName)` | `descriptor.Schema` properties plus relations `fill()` takes (not in `@Guarded()`, no belongs-to of a guarded foreign key), with `required`. `undefined` for an unknown name. |
| `getResponseSchema(typeName)` | `descriptor.ResponseSchema` properties plus relations not in `@Hidden()`, no `required`. When `ResponseSchema` has no properties and `descriptor.Schema` has, it is rebuilt from `descriptor.Columns`, or, with no columns, taken from `descriptor.Schema` minus `@Hidden()` columns. |

`SCHEMA_SYMBOL` from `@spinajs/orm` is `Symbol.for('ORM_SCHEMA_SYMBOL')`. Nothing in `@spinajs/orm` reads it. It is a different symbol from the `SCHEMA_SYMBOL` that `@spinajs/validation`'s `@Schema()` writes.

## Important behaviour

- Schemas exist only after `Orm` resolves. Before that, `descriptor.Schema` and `descriptor.ResponseSchema` are `{}` and `ModelSchemaProvider` returns `undefined`.
- A model whose connection is missing is skipped with a warning; it keeps empty schemas.
- The schema describes the database table, not the TypeScript class. A property with no column has no schema entry; a column with no property has one.
- `required` lists every column that is not nullable and not auto-increment. A column with a database default is still required.
- The request flavour keeps `@Hidden()` columns: hiding a value on the way out does not stop a client sending it. Use `@Ignore()` for a property outside the table.
- The request flavour drops `@Guarded()` columns, `required` included: `fill()` never takes them from a request. The response flavour keeps them.
- Driver overrides apply to the response flavour only. On mysql a `DECIMAL` is `number` in a request and `string` in a response.
- `@spinajs/orm-postgres` reflects PostgreSQL's `udt_name`. The names `int2`, `int4`, `int8`, `float4`, `float8` and `bool` are not in the column mapping, so those columns publish `{ type: 'string' }` unless `@Bool()`, `@Int64()` or `@DateTime()` sets the type.
- `nullable: true` is the OpenAPI 3.0 keyword, not a JSON Schema type union.
- `ModelSchemaProvider` maps models by class name. Two model classes with the same name share one entry: the one registered last wins.
- Models registered after `ModelSchemaProvider.resolve()` ran are not in its map.
- In this monorepo `@spinajs/http-swagger` is the consumer of `SchemaProvider`. Request validation reads `@Schema()` metadata and route argument schemas, not `ModelSchemaProvider`.
- `@spinajs/http-swagger` publishes one component `<Name>` when both flavours agree. When they differ, the response keeps `<Name>` and the request becomes `<Name>Request`.
- An `@Int64()` column has the same type in both flavours, whatever the driver's `ResponseSchemaTypes` say about `bigint`.

## Best practices

- Mark secrets with `@Hidden()` (a password hash, an internal key). It removes them from responses and from the response schema in one place.
- Attach `@DateTime()` or `@Bool()` to columns stored as text or `tinyint`. The schema then publishes `date-time` or `boolean` instead of the storage type.
- Set column comments in migrations; they become `description` in the published API.
- When a driver returns a type differently from what it accepts, declare it in `ResponseSchemaTypes`, not in model code.

## Patterns and antipatterns

```ts
// Don't: orm's SCHEMA_SYMBOL is not the key @Schema() writes, this is always undefined
import { SCHEMA_SYMBOL } from '@spinajs/orm';
const dtoSchema = Reflect.getMetadata(SCHEMA_SYMBOL, CreateInvoiceDto.prototype);

// Do: read @Schema() metadata with the validation package's symbol
import { SCHEMA_SYMBOL } from '@spinajs/validation';
const dtoSchema = Reflect.getMetadata(SCHEMA_SYMBOL, CreateInvoiceDto.prototype);
```

```ts
// Don't: @Ignore() drops the column from the request schema and from every write
@Ignore()
public PasswordHash: string;

// Do: @Hidden() keeps it in the request schema and drops it from responses and dehydrate()
@Hidden()
public PasswordHash: string;
```

## Examples

### Keep a password hash out of the published response

```ts sample
import { Connection, Hidden, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('accounts')
export class Account extends ModelBase<Account> {
  @Primary()
  public Id: number;

  public Email: string;

  // in getSchema('Account'), absent from getResponseSchema('Account') and from dehydrate()
  @Hidden()
  public PasswordHash: string;
}
```

### Inspect both schemas of a model

```ts sample
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, buildModelJsonSchema } from '@spinajs/orm';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Number: string;

  public Total: number;
}

export async function invoiceSchemas() {
  // schemas are built from the reflected table while Orm resolves
  await DI.resolve(Orm);

  const descriptor = Invoice.getModelDescriptor();

  return {
    request: descriptor.Schema,
    response: descriptor.ResponseSchema,
    rebuilt: buildModelJsonSchema(descriptor, 'response'),
  };
}
```

### List the JSON schema of a model's money columns

SQLite reports `DECIMAL(10,2)` and MySQL `decimal`; `normalizeSqlType()` gives both the same name.

```ts sample
import { IColumnJsonSchema, ModelBase, columnToSchema, normalizeSqlType } from '@spinajs/orm';

export function moneyColumns(model: typeof ModelBase): Record<string, IColumnJsonSchema> {
  const descriptor = model.getModelDescriptor();
  const money: Record<string, IColumnJsonSchema> = {};

  for (const column of descriptor.Columns) {
    if (['decimal', 'numeric'].includes(normalizeSqlType(column.Type ?? ''))) {
      const converter = descriptor.Converters.get(column.Name);
      // the request shape: no driver overrides
      money[column.Name] = columnToSchema(column, {}, converter?.Class, converter?.Options);
    }
  }

  return money;
}
```

### Ask every schema provider for a model's response contract

```ts sample
import { Autoinject } from '@spinajs/di';
import { SchemaProvider } from '@spinajs/validation';

export class ContractExporter {
  @Autoinject(SchemaProvider)
  protected SchemaProviders!: SchemaProvider[];

  public responseOf(typeName: string): Record<string, unknown> | undefined {
    const response = this.SchemaProviders.map((p) => p.getResponseSchema(typeName)).find((s) => !!s);
    return response ?? this.SchemaProviders.map((p) => p.getSchema(typeName)).find((s) => !!s);
  }
}
```

## Related

- [Models](./02-models.md): `@Hidden()`, `@Ignore()` and the column descriptors the schema is built from.
- [Converters and hydration](./04-converters-and-hydration.md): the converter decorators that change a property's published type.
- [Relations](./06-relations.md): the relations `ModelSchemaProvider` adds as properties.
- [Connections](./01-connections.md): `OrmDriver` and the connection a model needs before its schema exists.
- [Architecture](./12-architecture.md): where `ResponseSchemaTypes` sits among the driver extension points.
- [`@spinajs/orm-mysql`](../orm-mysql/README.md): declares `DECIMAL` as `string` on responses.
- [`@spinajs/orm-mssql`](../orm-mssql/README.md): registers `IsoDatetimeValueConverter`, which the datetime rule recognises.
- [`@spinajs/orm-http`](../orm-http/README.md): uses models as route bodies and responses that the schemas describe.
