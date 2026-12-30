# HTTP007

**Page reply without a page parameter.** Severity: warning. Reported by: `spinajs doctor`, `spinajs build`. The build reports a page inside a union reply.

## What it finds

A route that returns the `@spinajs/http` `Page<T>` or `CursorPage<T>` but has no page parameter (`page`, or `cursor` / `after`) among its query arguments: the generated client cannot page through it. The build reports the same code for a page inside a union reply (`Ok<Page<T>> | NotFound`), which it does not mark, and doctor repeats it.

## Why it matters

A route that returns a page gets a `pagination` field in the manifest, which the generated client reads to page through the list. Without a page parameter the client gets no infinite query for the route. A union reply is not marked at all, because one reply schema cannot describe several answers. See [Paginated replies](../../http/10-responses.md#paginated-replies).

## Example

```ts sample
// src/controllers/products.ts
import { BaseController, BasePath, Get, Ok, Public, Query } from '@spinajs/http';
import type { Page } from '@spinajs/http';

interface ProductDto {
  id: number;
  name: string;
}

@BasePath('products')
@Public('demo API')
export class ProductsController extends BaseController {
  @Get()
  public list(@Query() search?: string): Promise<Ok<Page<ProductDto>>> {
    return Promise.resolve(new Ok({ items: [], total: search ? 0 : 0 }));
  }
}
```

## Fix

Read the page from the query, with `PageQuery` for `Page<T>` or `CursorQuery` for `CursorPage<T>`. For a union reply, return the page type itself and throw for the other answers (`ResourceNotFound` becomes a 404).

```ts sample
// src/controllers/products.ts
import { BaseController, BasePath, Get, Ok, Public, Query } from '@spinajs/http';
import type { Page, PageQuery } from '@spinajs/http';

interface ProductDto {
  id: number;
  name: string;
}

@BasePath('products')
@Public('demo API')
export class ProductsController extends BaseController {
  @Get()
  public list(@Query() query: PageQuery & { search?: string }): Promise<Ok<Page<ProductDto>>> {
    return Promise.resolve(new Ok({ items: [], total: query.page ?? 0 }));
  }
}
```

## Output

```text
warning HTTP007  src/controllers/products.ts:12:3  ProductsController.list returns a page but has no page parameter (page): the generated client gets no infinite query for it.
```

## Related

- [Paginated replies](../../http/10-responses.md#paginated-replies): `Page`, `CursorPage`, `PageQuery`, `CursorQuery`.
- [All diagnostic codes](README.md).
