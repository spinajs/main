# Redacting values for logs

A request URL and a request body often hold secrets: a reset token in the query, a password in a field. These functions make a copy that is safe to log or to store in an audit trail. The access log and the error log lines use `redactUrl()`, and `@spinajs/audit-http` uses all of them.

| Export | Returns |
| --- | --- |
| `redactUrl(url)` | The URL with every query value replaced by `[redacted]`. A query key stays only when it is a short identifier (at most 32 letters, digits, `_`, `.`, `-`, `[`, `]`) and has a value. Anything else, such as `?eyJhbGciOi`, is replaced as a whole. `undefined` gives `''`. |
| `urlPath(url)` | The URL without its query. `undefined` gives `''`. |
| `redactFields(value, keys)` | A deep copy in which the value of each matching key is `[redacted]`. A key matches when it contains one of `keys`, in any case: `token` also covers `accessToken` and `refresh_token`. |
| `sensitiveKeyMatcher(keys)` | The test `redactFields()` uses, `(key) => boolean`. |
| `REDACTED` | The text `[redacted]`. |

## Log a failed partner call

```ts sample
import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { redactFields, redactUrl } from '@spinajs/http';

const SECRETS = ['password', 'token', 'secret', 'iban'];

@Injectable()
export class PartnerCallLog {
  @Logger('partners')
  protected Log: Log;

  public failed(url: string, body: unknown, status: number) {
    // /orders?token=[redacted], { customer: { iban: '[redacted]' }, total: 120 }
    this.Log.warn({ url: redactUrl(url), body: redactFields(body, SECRETS), status }, 'partner call failed with ${status}');
  }
}
```

## Important behaviour

- `redactUrl()` leaves the path as it is. A secret in the path (`/reset/8f3c`) stays, so log the route's path instead, as the [access log](19-request-storage-and-tracing.md#reqstorage-fields) does.
- `redactFields()` looks at keys only. A secret in a free text value, or under a name you did not list, stays.
- Short words match too much: `pin` also hides `shipping`.
- `redactFields()` never changes its input. In the copy, binary data becomes `[binary]`, a circular reference `[circular]`, everything below 32 levels `[too deep]`, and a `bigint` its decimal text. A `Date` is kept.
- An object with a `toJSON()` or private state is copied by its own enumerable properties only.

## Related

- [Request storage and tracing](19-request-storage-and-tracing.md): what the access log writes.
- [Audit of HTTP requests](../audit-http/01-audit.md): records requests with redacted fields.
