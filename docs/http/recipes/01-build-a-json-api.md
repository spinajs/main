# Build a validated JSON API for one resource

Expose a resource over HTTP with list, read, create, update and delete routes. Inputs are converted and checked against JSON schemas before your code runs, a missing record answers 404 without any HTTP code in your service, and the list route returns a page the generated client can walk.

## When to use

- You start a new REST endpoint and want the usual five routes with input validation.
- You want services that throw domain errors and controllers that stay a few lines long.

## What you need

- Packages: `@spinajs/http`, `@spinajs/di`, `@spinajs/validation`, `@spinajs/exceptions`, `@spinajs/configuration`, `@spinajs/fs`
- `tsconfig.json` with `experimentalDecorators`, `emitDecoratorMetadata` and `useDefineForClassFields: false` ([Install](../README.md#install)).

## Steps

1. Write the request bodies, the service and the controller. In an app they live in separate files; the controller file goes into a controllers directory.

   - A class with `@Schema` is validated wherever a route takes it as an argument. Its constructor receives the plain object and copies it.
   - The service knows nothing about HTTP: a missing product is a `ResourceNotFound`, which the error handler answers with 404.
   - `@BasePath` sets the URL segment, each route decorator a method and a path, each parameter decorator where an argument comes from. The second argument of `@Get` holds per-argument schemas.

```ts sample
import { Autoinject, Singleton } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { BaseController, BasePath, Body, Created, Del, Get, NoContent, Ok, Param, Patch, Post, Query } from '@spinajs/http';
import type { Page } from '@spinajs/http';
import { Schema } from '@spinajs/validation';

// products/dto.ts
@Schema({
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    price: { type: 'number', minimum: 0 },
    tags: { type: 'array', items: { type: 'string', maxLength: 32 }, maxItems: 10 },
  },
  required: ['name', 'price'],
  additionalProperties: false,
})
export class NewProduct {
  public name: string;
  public price: number;
  public tags?: string[];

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

// products/catalog.ts
export interface Product {
  id: number;
  name: string;
  price: number;
  tags: string[];
}

@Singleton()
export class ProductCatalog {
  protected Products = new Map<number, Product>();
  protected NextId = 1;

  public list(page: number, pageSize: number): Page<Product> {
    const all = [...this.Products.values()];
    return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length };
  }

  public get(id: number): Product {
    const product = this.Products.get(id);
    if (!product) {
      throw new ResourceNotFound(`product ${id} not found`);
    }
    return product;
  }

  public add(data: NewProduct): Product {
    const product = { id: this.NextId++, name: data.name, price: data.price, tags: data.tags ?? [] };
    this.Products.set(product.id, product);
    return product;
  }

  public change(id: number, changes: ProductChanges): Product {
    const product = { ...this.get(id), ...changes };
    this.Products.set(id, product);
    return product;
  }

  public remove(id: number): void {
    this.get(id);
    this.Products.delete(id);
  }
}

// controllers/products.ts
@BasePath('products')
export class ProductsController extends BaseController {
  @Autoinject()
  protected Catalog: ProductCatalog;

  /** GET /api/v1/products?page=2&pageSize=20 */
  @Get('/', { page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100 } })
  public list(@Query() page?: number, @Query() pageSize?: number): Ok<Page<Product>> {
    return new Ok(this.Catalog.list(page ?? 1, pageSize ?? 20));
  }

  /** GET /api/v1/products/7 */
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok(this.Catalog.get(id));
  }

  /** POST /api/v1/products  { "name": "Desk lamp", "price": 49 } */
  @Post('/')
  public create(@Body() product: NewProduct) {
    const created = this.Catalog.add(product);
    return new Created(created, { Headers: [{ Name: 'Location', Value: `/api/v1/products/${created.id}` }] });
  }

  /** PATCH /api/v1/products/7  { "price": 39 } */
  @Patch(':id')
  public update(@Param() id: number, @Body() changes: ProductChanges) {
    return new Ok(this.Catalog.change(id, changes));
  }

  /** DELETE /api/v1/products/7 */
  @Del(':id')
  public remove(@Param() id: number) {
    this.Catalog.remove(id);
    return new NoContent(null);
  }
}
```

2. In a [config file](../../configuration/03-config-files.md) of the app, tell the app where the controllers are, give every route a version prefix, and name a default file provider, which `fsService` needs to boot:

```ts title="src/config/app.ts"
// compiled to lib/config/app.js
import { join } from 'node:path';

export default {
  system: { dirs: { controllers: [join(process.cwd(), 'lib', 'controllers')] } },
  fs: {
    defaultProvider: 'local',
    providers: [{ service: 'fsNative', name: 'local', basePath: join(process.cwd(), 'data') }],
  },
  http: {
    port: 3000,
    controllers: { route: { prefix: 'api/v1' } },
  },
};
```

3. Boot the container and start the server in the app entry:

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
}

void main();
```

4. Try it:

```sh
curl -X POST localhost:3000/api/v1/products -H 'content-type: application/json' -d '{"name":"Desk lamp","price":49}'
# 201 {"id":1,"name":"Desk lamp","price":49,"tags":[]} with Location: /api/v1/products/1
curl -X POST localhost:3000/api/v1/products -H 'content-type: application/json' -d '{"name":"","price":-1}'
# 400 application/problem+json; "errors" lists each failed rule
curl localhost:3000/api/v1/products/99
# 404 application/problem+json; "detail": "product 99 not found"
curl 'localhost:3000/api/v1/products?page=1&pageSize=500'
# 400: pageSize is above its maximum
```

## How it works

- At startup `Controllers` scans `system.dirs.controllers`, registers each controller in DI (so `@Autoinject` works in it) and builds its routes; see [Controllers and routing](../02-controllers-and-routing.md).
- Per request, each argument is read from its source, converted to the declared type (`'7'` becomes `7`) and validated; a class argument is then built with `new NewProduct(body)`. A failure answers 400 before the action runs; see [Validation and conversion](../04-route-arguments.md#validation-and-conversion).
- The action returns a `Response`. `Ok`, `Created` and `NoContent` set the status, and the format follows the `Accept` header (JSON by default); see [Responses](../10-responses.md).
- A thrown exception goes to the error handler, which picks the response mapped to its class: `ResourceNotFound` answers 404, `ValidationFailed` 400; see [Error handling](../11-error-handling.md).
- `Page<T>` is a type only. The compiler marks the route as paginated in the app manifest, and the generated client pages through it with `page` and `pageSize`; see [Paginated replies](../10-responses.md#paginated-replies).

## Variations

- **Required query values.** The schema is the first argument of `@Query`, the options the second: `@Query(null, { required: true }) q: string`.
- **Arrays of DTOs.** TypeScript erases the element type; add `@Type(Array.ofType(NewProduct))` next to `@Body()` so every item is built and validated.
- **Cursor pages.** For a list that cannot count its rows, return `CursorPage<T>` (`{ items, next }`) and take `@Query() cursor?: string`.
- **Other formats.** `http.AcceptHeaders: 1 | 2 | 4` lets clients ask for XML as well; `Json` always answers JSON, whatever the `Accept` header says.
- **More argument sources.** `@Header`, `@Cookie`, `@Ip`, `@RequestId`, `@Uuid`, `@PKey` and `@FromDI` are listed in [Route arguments](../04-route-arguments.md#decorators).
- **Models from the database.** `@FromModel()` and `@AsModel()` of [`@spinajs/orm-http`](../../orm-http/README.md) load and save ORM models as route arguments.

## Pitfalls

- An action must return a `Response`. A plain object answers 500; `undefined` or `null` answers 404.
- Write route paths without a leading slash: `@Get('/pending')` under `@BasePath('orders')` gives `/orders//pending`.
- `@Query({ required: true })` passes the options as a schema. Write `@Query(null, { required: true })`.
- A single `@Body()` receives `req.body.<name>` when the body has a field named like the parameter, else the whole body. Do not name a DTO parameter like one of the DTO's own fields.
- Without a [manifest](../../manifest/README.md), parameter names are read from the compiled code. Do not minify controller code.

## See also

- [Controllers and routing](../02-controllers-and-routing.md)
- [Route arguments](../04-route-arguments.md)
- [Responses](../10-responses.md)
- [Return consistent API errors](02-return-consistent-errors.md)
