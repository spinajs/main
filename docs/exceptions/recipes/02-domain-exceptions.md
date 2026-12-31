# Name your failures with domain exceptions

Subclass a semantic exception to name the rule that failed: `class InvoiceLocked extends Forbidden`. Callers can catch the kind (`Forbidden`) or the exact rule (`InvoiceLocked`), the HTTP status is inherited, and the class decides which of its fields the client sees.

## When to use

- Two failures of the same kind need different handling: "invoice is paid" and "invoice is exported" are both a 403, but the client shows different messages.
- Clients branch on a reason code, not on the message text.
- The exception carries server-side context (the loaded row, a gateway response) that must stay out of the response.

## What you need

- Packages: `@spinajs/exceptions`; `@spinajs/http` for the HTTP answer.
- No registration: the HTTP error map finds the mapped base class by walking up the class chain.

## Steps

1. Extend the semantic class whose status fits: `Forbidden` (403), `ResourceNotFound` (404), `ResourceDuplicated` (409), `BadRequest` or `InvalidArgument` (400), `AuthenticationFailed` (401).
2. Add a `code` field for the reason the client branches on. A string `code` on an `Exception` subclass goes into the body without listing it.
3. List any other field the client needs in `static problemFields`. Fields not listed stay on the server.
4. Optionally set `static problemType` to a URI that documents the error.
5. Throw it from domain code; catch it by kind or by rule.

```ts sample
import { Forbidden } from '@spinajs/exceptions';

export const INVOICE_LOCK_REASONS = ['exported', 'paid', 'cancelled'] as const;
export type InvoiceLockReason = (typeof INVOICE_LOCK_REASONS)[number];

interface Invoice {
  id: number;
  number: string;
  customerId: number;
  status: 'draft' | InvoiceLockReason;
}

export class InvoiceLocked extends Forbidden {
  static readonly problemType = 'https://errors.example.com/invoice-locked';
  static readonly problemFields = ['invoiceNumber'];

  public readonly invoiceNumber: string;

  // Server-side context: not in problemFields, so it never reaches the body.
  public readonly invoice: Invoice;

  constructor(public readonly code: InvoiceLockReason, invoice: Invoice) {
    super(`invoice ${invoice.number} is locked: ${code}`);
    this.invoiceNumber = invoice.number;
    this.invoice = invoice;
  }
}

export function renameCustomer(invoice: Invoice, customerId: number): Invoice {
  if (invoice.status !== 'draft') {
    throw new InvoiceLocked(invoice.status, invoice);
  }
  return { ...invoice, customerId };
}

const paid: Invoice = { id: 42, number: '2026-0042', customerId: 3, status: 'paid' };

try {
  renameCustomer(paid, 8);
} catch (err) {
  if (err instanceof InvoiceLocked) {
    console.log(err.code, err.invoice.customerId); // paid 3
  }
  if (err instanceof Forbidden) {
    console.log(err.name); // InvoiceLocked
  }
}
```

Thrown from a controller, `InvoiceLocked` answers 403:

```json
{
  "type": "https://errors.example.com/invoice-locked",
  "title": "Invoice Locked",
  "status": 403,
  "detail": "invoice 2026-0042 is locked: paid",
  "instance": "/invoices/:id",
  "code": "paid",
  "invoiceNumber": "2026-0042"
}
```

## How it works

- `@spinajs/http` looks up `InvoiceLocked` by class name in its error map, finds nothing, walks up to `Forbidden` and answers with `ForbiddenResponse` (403). An exact mapping for `InvoiceLocked` would win; see [Map an exception to a status of its own](04-custom-http-status.md).
- The body is built by `toProblem` in `@spinajs/http`: `title` from the class name, `detail` from the message, `code` when it is a string on an `Exception` subclass, and the fields named in `static problemFields`. Statics are inherited, so a subclass of `InvoiceLocked` sends `invoiceNumber` too.
- `Exception` already sets `name` to the class name; a subclass does not need to.

See [Domain exceptions](../02-domain-exceptions.md) and [Problem bodies](../../http/11-error-handling.md#problem-bodies).

## Variations

- **A field for one throw only.** `withProblemFields(err, fields)` from `@spinajs/http` sets the fields on an error built on the spot and lists them for the body:

  ```ts sample
  import { Forbidden } from '@spinajs/exceptions';
  import { withProblemFields } from '@spinajs/http';

  export function checkUploadQuota(usedMb: number, limitMb: number): void {
    if (usedMb >= limitMb) {
      throw withProblemFields(new Forbidden('upload quota reached'), { limitMb });
    }
  }
  ```

- **A family of errors.** Declare a base per area (`class BillingRefused extends Forbidden {}`) and subclass it per rule. Callers catch the area, and the status stays in one place.
- **Hide context from `JSON.stringify` too.** A field that must not appear in any serialization (a log line that stringifies the error) can be defined non-enumerable: `Object.defineProperty(this, 'invoice', { value: invoice, enumerable: false })` next to a `declare readonly invoice: Invoice`.

## Pitfalls

- **Extending `Error` instead of a semantic class answers 500.** A plain `Error` subclass has no mapping.
- **The lookup is by class name.** A domain class named `BadRequest` takes the `BadRequest` status whatever it extends, two classes with one name share a mapping, and a minifier that renames classes breaks the lookup.
- **`http.errors.includeFields` applies to every exception.** A name listed there is copied from any class that has it. Prefer `static problemFields` on the class.
- **Extending `UnexpectedServerError` or `IOFail` hides `detail` and `code` in production.** They answer through `ServerError`, which sends a generic message there.

## See also

- [Domain exceptions](../02-domain-exceptions.md)
- [Problem bodies](../../http/11-error-handling.md#problem-bodies)
- [Throw an exception that answers the right HTTP status](01-throw-the-right-exception.md)
- [Give API clients stable error codes](03-stable-error-codes.md)
