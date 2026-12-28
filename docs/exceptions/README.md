# `@spinajs/exceptions`

The shared exception classes of SpinaJS: one base class, `Exception`, and eighteen subclasses such as `ResourceNotFound`, `Forbidden` and `InvalidArgument`. Most SpinaJS packages throw them, and `@spinajs/http` answers each one with an HTTP status.

## Install

```sh
npm install @spinajs/exceptions
```

## Features

| Feature | What it does |
| --- | --- |
| [Exception classes](01-exception-classes.md) | Which class to throw for which failure, and the HTTP status `@spinajs/http` gives it |
| [Domain exceptions](02-domain-exceptions.md) | Name the rule that failed, add a stable code, keep the HTTP status of the base class |
| [HTTP error mapping](03-http-error-mapping.md) | Give your own exception a status, or change the status of a shipped one |
| [Error helpers](04-error-helpers.md) | Log, convert and test a caught value of unknown type, also across package copies |
| [Recipes](recipes/README.md) | Step-by-step guides, from picking the right class to stable codes and custom statuses |

## Quick start

```ts sample
import { InvalidArgument, ResourceNotFound } from '@spinajs/exceptions';

interface Invoice {
  id: number;
  total: number;
}

const invoices = new Map<number, Invoice>([[1, { id: 1, total: 120 }]]);

export function findInvoice(id: number): Invoice {
  if (!Number.isInteger(id) || id <= 0) {
    throw new InvalidArgument(`invoice id must be a positive integer, got ${id}`, 'id', 'INVALID_ID');
  }

  const invoice = invoices.get(id);
  if (!invoice) {
    throw new ResourceNotFound(`invoice ${id} does not exist`);
  }

  return invoice;
}

try {
  findInvoice(42);
} catch (err) {
  if (err instanceof ResourceNotFound) {
    console.log(err.message); // invoice 42 does not exist
  }
}
```

Thrown from a controller, the `ResourceNotFound` answers HTTP 404 and the `InvalidArgument` answers HTTP 400.

## Not in this package

It does not map exceptions to HTTP responses: [`@spinajs/http`](../http/README.md) does that, by class name. It has no DI services and no configuration.

## Related packages

- [`@spinajs/http`](../http/README.md): its error handler maps these classes to HTTP responses.
- [`@spinajs/di`](../di/README.md): holds the `__http_error_map__` map that `@HandleException` fills.
- [`@spinajs/orm`](../orm/README.md): `OrmException` and its subclasses extend `Exception`.
