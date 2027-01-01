# Throw an exception that answers the right HTTP status

Throw the `@spinajs/exceptions` class that says what went wrong, and let it leave the controller. `@spinajs/http` picks the status from the class, so service code never names an HTTP code and stays usable from jobs, CLI commands and tests.

## When to use

- A service finds a missing row, a duplicate, an invalid argument or a refused action.
- The same service runs under HTTP and outside it (a queue job, a CLI command), and each caller reacts differently.
- You want one consistent error body for every route instead of hand-built error responses.

## What you need

- Packages: `@spinajs/exceptions`; `@spinajs/http` for the HTTP answer.
- Nothing to register or configure: `@spinajs/http` maps the shipped classes when it loads.

## Steps

1. In the service, throw the class whose meaning fits. Pick it from the table in [Exception classes](../01-exception-classes.md#semantic-subclasses-and-their-http-status).
2. In the controller, call the service and return its result. Do not catch: the error handler answers.
3. In a non-HTTP caller, catch and branch with `instanceof`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { Exception, Forbidden, InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { BaseController, BasePath, Get, Ok, Param, Post } from '@spinajs/http';

interface Invoice {
  id: number;
  status: 'draft' | 'approved';
  total: number;
}

@Injectable()
export class InvoiceService {
  private invoices = new Map<number, Invoice>([[1, { id: 1, status: 'draft', total: 1800 }]]);

  public get(id: number): Invoice {
    if (!Number.isInteger(id) || id <= 0) {
      throw new InvalidArgument(`invoice id must be a positive integer, got ${id}`, 'id', 'INVALID_ID'); // 400
    }

    const invoice = this.invoices.get(id);
    if (!invoice) {
      throw new ResourceNotFound(`invoice ${id} does not exist`); // 404
    }
    return invoice;
  }

  public approve(id: number, approvalLimit: number): Invoice {
    const invoice = this.get(id);
    if (invoice.status === 'approved') {
      throw new ResourceDuplicated(`invoice ${id} is already approved`); // 409
    }
    if (invoice.total > approvalLimit) {
      throw new Forbidden(`invoice ${id} is over the approval limit of ${approvalLimit}`); // 403
    }

    invoice.status = 'approved';
    return invoice;
  }
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Autoinject()
  protected Invoices!: InvoiceService;

  @Get(':id')
  public read(@Param() id: number) {
    return new Ok(this.Invoices.get(id));
  }

  @Post(':id/approve')
  public approve(@Param() id: number) {
    return new Ok(this.Invoices.approve(id, 1000));
  }
}

// A nightly job calls the same service and decides per failure kind.
export function approveBatch(service: InvoiceService, ids: number[]): string[] {
  const report: string[] = [];
  for (const id of ids) {
    try {
      service.approve(id, 5000);
      report.push(`${id}: approved`);
    } catch (err) {
      if (err instanceof ResourceDuplicated || err instanceof ResourceNotFound) {
        report.push(`${id}: skipped (${err.message})`);
      } else if (err instanceof Exception) {
        report.push(`${id}: failed (${err.name})`);
      } else {
        throw err;
      }
    }
  }
  return report;
}
```

A `GET /invoices/42` answers 404 with a problem document:

```json
{ "type": "about:blank", "title": "Resource Not Found", "status": 404, "detail": "invoice 42 does not exist", "instance": "/invoices/:id" }
```

## How it works

- Every class extends `Exception`, which extends `Error`. `Exception` sets `name` to the class name, so logs print `ResourceNotFound: invoice 42 does not exist`.
- The `@spinajs/http` error handler looks up the class **name** in the `__http_error_map__` DI map and walks up the class chain until it finds a mapped name. No match answers 500.
- The body is an RFC 9457 problem document: `type`, `title` (the class name in words), `status`, `detail` (the message), `instance` (the path of the matched route, with its parameters as declared). Other fields of the exception are left out unless you list them; see [Name your failures with domain exceptions](02-domain-exceptions.md).

See [Exception classes](../01-exception-classes.md) for every class and its status, and [Error handling](../../http/11-error-handling.md) for the handler.

## Variations

- **Keep the cause.** Pass the original error as the last constructor argument: `new IOFail('cannot read template', err)`. It is stored in `inner` and `cause`, both non-enumerable, and never sent to the client.

  ```ts sample
  import { IOFail, ResourceNotFound } from '@spinajs/exceptions';
  import { readFile } from 'node:fs/promises';

  export async function loadTemplate(path: string): Promise<string> {
    try {
      return await readFile(path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ResourceNotFound(`template ${path} does not exist`, err);
      }
      throw new IOFail(`cannot read template ${path}`, err);
    }
  }
  ```

- **Send `fieldName` and `errorCode` of `InvalidArgument`.** They are left out of the body by default. List them in `http.errors.includeFields` so a form can highlight the field:

  ```json
  { "http": { "errors": { "includeFields": ["fieldName", "errorCode"] } } }
  ```

- **Catch at the edge, not in every action.** For one route that must answer differently, use `@OnError` from `@spinajs/http`; see [Route error handlers](../../http/11-error-handling.md#route-error-handlers).

## Pitfalls

- **`InvalidOperation`, `InvalidOption`, `NotSupported`, `ConnectionNotFound` and plain `Exception` answer 500.** They have no mapping. Throw them for programming and configuration faults, not for a client mistake.
- **A plain `Error` or `TypeError` answers 500 and logs a warning** that its type has no assigned response.
- **In production, a 500 hides the message.** In production (`configuration.isProduction`, else `APP_ENV`, then `NODE_ENV`), an error answered by `ServerError` sends `detail: "Internal server error"` and no `code`. Use a mapped class when the client must read the message.
- **`instanceof` needs one installed copy of the package.** With two copies, test with `isErrorOf`; see [Log and test caught errors](05-handle-unknown-errors.md).

## See also

- [Exception classes](../01-exception-classes.md)
- [Error handling](../../http/11-error-handling.md)
- [Name your failures with domain exceptions](02-domain-exceptions.md)
- [Map an exception to a status of its own](04-custom-http-status.md)
