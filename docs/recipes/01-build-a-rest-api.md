# Build a REST API for one resource end to end

Expose a database table as a protected, validated, documented REST resource. The ORM maps the table, `@spinajs/orm-http` loads rows from route parameters and filters lists, `@spinajs/validation` checks request bodies, `@spinajs/authz-http` refuses callers without the permission, and `spinajs generate:openapi` writes the OpenAPI document from the same code.

## When to use

- You start a new resource (products, projects, invoices) and want the five usual routes with every layer in place from day one.
- You want to see how the main SpinaJS packages fit together before you read each one.

## What you need

- Packages: `@spinajs/http`, `@spinajs/orm` with a driver (`@spinajs/orm-sqlite` here), `@spinajs/orm-http`, `@spinajs/validation`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-http`, `@spinajs/fs`
- Dev dependencies for the document: `@spinajs/cli`, `@spinajs/compiler`, `@spinajs/openapi`
- A signed-in caller: [Sign users in and protect routes](02-sign-in-and-protect-routes.md) sets up authentication. Until then every route below answers 401.

## Steps

1. Configure the database, the controllers directory, the file provider `fsService` needs to boot, and the permissions with a role that grants them:

```ts
// src/config/app.ts, compiled to lib/config/app.js
import { join } from 'node:path';

export default {
  system: { dirs: { controllers: [join(process.cwd(), 'lib', 'controllers')] } },
  fs: {
    defaultProvider: 'local',
    providers: [{ service: 'fsNative', name: 'local', basePath: join(process.cwd(), 'data') }],
  },
  db: {
    DefaultConnection: 'main',
    Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite', Filename: 'data/shop.sqlite' }],
  },
  http: { port: 3000, controllers: { route: { prefix: 'api/v1' } } },
  authz: {
    permissions: {
      'product:read': {},
      'product:create': {},
      'product:update': {},
      'product:delete': { consistency: 'fresh' },
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        'catalog.viewer': { grants: ['product:read'] },
        'catalog.editor': { extends: ['catalog.viewer'], grants: ['product:create', 'product:update', 'product:delete'] },
      },
    },
  },
};
```

2. Create the table with a migration (`npx spinajs migrate-create --name CreateProducts`, then `npx spinajs migrate-up`); see [Change the schema with a migration](../orm/recipes/08-change-the-schema-with-a-migration.md). Then declare the model. `@Filterable` lists the columns and operators a client may filter on.

```ts sample
import { Connection, CreatedAt, Model, ModelBase, Primary, SoftDelete } from '@spinajs/orm';
import { Filterable } from '@spinajs/orm-http';
import { DateTime } from 'luxon';

// models/product.ts
@Connection('default')
@Model('products')
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Name: string;

  @Filterable(['eq', 'gt', 'lt', 'gte', 'lte'])
  public Price: number;

  @CreatedAt()
  public CreatedAt: DateTime;

  @SoftDelete()
  public DeletedAt: DateTime;
}
```

3. Write the request bodies and the controller. Each route names the permission it needs; the routes that work on one row name the row as the checked resource and receive it already loaded.

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Body, Created, Del, Get, NoContent, Ok, Patch, Post } from '@spinajs/http';
import { Connection, CreatedAt, Model, ModelBase, Primary, SoftDelete } from '@spinajs/orm';
import { Filter, Filterable, FromModel } from '@spinajs/orm-http';
import type { IFilterRequest } from '@spinajs/orm-http';
import { Schema } from '@spinajs/validation';
import { DateTime } from 'luxon';

@Connection('default')
@Model('products')
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Name: string;

  @Filterable(['eq', 'gt', 'lt', 'gte', 'lte'])
  public Price: number;

  @CreatedAt()
  public CreatedAt: DateTime;

  @SoftDelete()
  public DeletedAt: DateTime;
}

// products/dto.ts
@Schema({
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    price: { type: 'number', minimum: 0 },
  },
  required: ['name', 'price'],
  additionalProperties: false,
})
export class NewProduct {
  public name: string;
  public price: number;

  constructor(data: Partial<NewProduct>) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    price: { type: 'number', minimum: 0 },
  },
  minProperties: 1,
  additionalProperties: false,
})
export class ProductChanges {
  public name?: string;
  public price?: number;

  constructor(data: Partial<ProductChanges>) {
    Object.assign(this, data);
  }
}

// controllers/products.ts
@BasePath('products')
export class ProductsController extends BaseController {
  /** GET /api/v1/products?filter={"op":"and","filters":[{"Column":"Price","Operator":"lt","Value":50}]} */
  @Get('/')
  @Access('product:read')
  public async list(@Filter(Product) filter: IFilterRequest) {
    const products = await Product.select().filter(filter?.filters, filter?.op);
    return new Ok(products.map((product) => product.dehydrate()));
  }

  /** GET /api/v1/products/7: 404 when the row does not exist */
  @Get(':product')
  @Access('product:read', { resource: fromParam('product', 'product') })
  public get(@FromModel() product: Product) {
    return new Ok(product.dehydrate());
  }

  @Post('/')
  @Access('product:create')
  public async create(@Body() data: NewProduct) {
    const product = await Product.create({ Name: data.name, Price: data.price });
    return new Created(product.dehydrate(), { Headers: [{ Name: 'Location', Value: `/api/v1/products/${product.Id}` }] });
  }

  @Patch(':product')
  @Access('product:update', { resource: fromParam('product', 'product') })
  public async update(@FromModel() product: Product, @Body() changes: ProductChanges) {
    product.Name = changes.name ?? product.Name;
    product.Price = changes.price ?? product.Price;
    // writes only the columns that changed
    await product.update();
    return new Ok(product.dehydrate());
  }

  @Del(':product')
  @Access('product:delete', { resource: fromParam('product', 'product') })
  public async remove(@FromModel() product: Product) {
    await product.destroy();
    return new NoContent(null);
  }
}
```

4. Boot the app. Import the packages that register services on import, then resolve the services in order:

```ts sample
import '@spinajs/orm-sqlite';
import '@spinajs/orm-http';
import '@spinajs/authz-rbac';
import '@spinajs/authz-http';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { Orm } from '@spinajs/orm';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Orm);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
}

void main();
```

5. Give a user the role and try the routes with that user's session cookie:

```sh
npx spinajs authz:assign user:7a4e2c1d-0b6f-4c55-9b8e-3f1d2a6c9e01 catalog.editor
curl -b cookies.txt -X POST localhost:3000/api/v1/products -H 'content-type: application/json' -d '{"name":"Desk lamp","price":49}'
# 201, Location: /api/v1/products/1
curl -b cookies.txt localhost:3000/api/v1/products/99
# 404 application/problem+json
curl -b cookies.txt -X POST localhost:3000/api/v1/products -H 'content-type: application/json' -d '{"name":""}'
# 400 application/problem+json; "errors" lists each failed rule
curl localhost:3000/api/v1/products
# 401: no principal
```

6. Write the OpenAPI document from the compiled app:

```sh
npm run build
npx spinajs build
npx spinajs generate:openapi --title "Shop API" --doc-version 1.0.0 --server-url http://localhost:3000
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant MW as Authn and principal middlewares
  participant AP as AccessPolicy
  participant ARG as Route arguments
  participant A as ProductsController
  participant DB as Product model
  C->>MW: PATCH /api/v1/products/7
  MW->>AP: req.storage.Principal
  AP->>AP: check product:update on product 7
  AP->>ARG: allowed
  ARG->>DB: FromModel loads row 7, 404 when absent
  ARG->>ARG: body validated, new ProductChanges(body)
  ARG->>A: update(product, changes)
  A->>DB: product.update()
  A-->>C: 200 JSON
```

- `@Access` adds a policy that runs before the arguments are read. No principal answers 401, a denial answers 403, both as `application/problem+json`. The permissions are checked against `authz.permissions` at boot, so a typo fails the start, not a request. See [Protecting routes](../authz-http/01-protecting-routes.md).
- `@FromModel()` reads the `:product` parameter, selects the row by its primary key and throws `OrmNotFoundException`, which `@spinajs/orm-http` answers with 404. See [Route arguments](../orm-http/02-route-args.md).
- A class argument with `@Schema` is validated before the action runs; a failure answers 400 with every failed rule. See [Validate request input](../validation/recipes/02-validate-request-input.md).
- `@Filter(Product)` validates the `filter` query value against a schema built from the `@Filterable` columns; `Product.select().filter()` turns it into `WHERE` conditions. See [Filtering](../orm-http/03-filtering.md).
- `spinajs build` records the routes, their argument types and their `@Access` rules in `app.manifest.json`; `generate:openapi` turns the manifest into OpenAPI 3.1, error replies as RFC 9457 problem documents. See [`@spinajs/openapi`](../openapi/README.md).

## Variations

- **Rows a caller may see.** A type-level `@Access('product:read')` on the list says "may read some products". To return only the rows a caller may read, filter the query with `.accessible('product:read')` of [`@spinajs/authz-orm`](../authz-orm/01-access-lists.md).
- **Owner rules.** Grant `{ permission: 'product:update', relation: 'owner' }` and the row-level routes decide on the loaded row; see [Decide on the row](../authz/recipes/02-decide-on-the-row.md).
- **Pages and sorting.** `PaginationDTO`, `@Sort` and `readPage` of `@spinajs/orm-http` validate page and order input; see [Pagination and ordering](../orm-http/05-pagination-and-order.md).
- **Validation from types.** With the manifest in `prefer` or `require` mode, a DTO without `@Schema` is validated against the schema derived from its TypeScript type; see [What is new in 4.x](../whats-new-4.0.md#validation-from-typescript-types).
- **A typed client.** `npx spinajs generate:client` writes a `fetch` client typed from the same controllers; see [`@spinajs/client`](../client/README.md).

## Pitfalls

- Name the `@FromModel()` argument after the URL placeholder (`:product` and `product`), or set `paramField`.
- Without `authz.models`, every check is denied: list the model the roles live in.
- A route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` is reported by `spinajs doctor` as `HTTP002`. Decide for each route.
- `dehydrate()` leaves out `@Hidden()` columns. Returning the model itself works too, but makes it easy to leak a column later.
- `fsService` does not boot without `fs.defaultProvider`, even in an app that stores no files.

## See also

- [Build a validated JSON API for one resource](../http/recipes/01-build-a-json-api.md)
- [Map a table to a model and query it](../orm/recipes/01-model-a-table-and-query-it.md)
- [Protect an operation with a permission](../authz/recipes/01-protect-an-operation.md)
- [Test the app](10-test-the-app.md)
