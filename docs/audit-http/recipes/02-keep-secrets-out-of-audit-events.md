# Keep secrets out of audit events

An audit trail is kept for years and read by people who must not see passwords, PINs or reset tokens. `Audit` redacts the body, the query and the URL before the event leaves the request; this recipe tunes what it hides, what it leaves out and what it hashes.

## When to use

- Your routes take fields the default list does not cover: a PIN, an IBAN, an API key, a one-time code.
- A route carries a secret in its path, such as a reset or invitation token.
- Uploads and imports would fill the trail with bodies nobody reads.
- You must tell that two requests used the same e-mail address without storing the address.

## What you need

- Packages: `@spinajs/audit-http`, `@spinajs/audit`, `@spinajs/http`
- `Audit` mounted on the routes ([Audit the routes that change data](01-audit-the-routes-that-change-data.md)).

## Steps

1. Extend the list of sensitive keys for the whole app. `audit.http.redact` replaces the default list, so spread `DEFAULT_AUDIT_REDACT` (`password`, `token`, `secret`, `authorization`, `cookie`, `card`) into it.

```ts sample
import { DEFAULT_AUDIT_REDACT } from '@spinajs/audit-http';

// the app's config file
export default {
  audit: {
    http: {
      redact: [...DEFAULT_AUDIT_REDACT, 'apikey', 'privatekey', 'otp', 'cvv', 'cvc', 'iban', 'passwd', 'pwd'],
    },
  },
};
```

   A key is sensitive when it contains an entry, ignoring case, at any depth of the body and the query: `token` covers `accessToken` and `refresh_token`. The whole value of a sensitive key is replaced with `[redacted]`, objects and arrays included.

2. Tune routes one by one. A mount's `redact` adds to the configured list; `includeBody: false` leaves the body out; `maxBodyBytes` caps its size.

```ts sample
import { Audit } from '@spinajs/audit-http';
import { BaseController, BasePath, Body, Middleware, Ok, Param, Post, Put } from '@spinajs/http';

@BasePath('account')
export class AccountController extends BaseController {
  // `pin` joins the configured keys on this route only
  @Post('pin')
  @Middleware(Audit, { action: 'account.pin.change', redact: ['pin'] })
  public changePin(@Body() change: object) {
    return new Ok({ changed: Object.keys(change).length > 0 });
  }

  // the token is a route parameter with a sensitive name, so the recorded url hides it
  @Post('reset/:token')
  @Middleware(Audit, { action: 'account.password.reset' })
  public resetPassword(@Param() token: string, @Body() reset: object) {
    return new Ok({ reset: token.length > 0 && reset !== null });
  }

  @Post('import')
  @Middleware(Audit, { action: 'account.import', includeBody: false })
  public importContacts(@Body() contacts: object) {
    return new Ok(contacts);
  }

  @Put('profile')
  @Middleware(Audit, { action: 'account.profile.update', maxBodyBytes: 4096 })
  public updateProfile(@Body() profile: object) {
    return new Ok(profile);
  }
}
```

   `POST /account/pin?lang=en` with `{ "currentPin": "1234", "newPin": "9876", "device": "web" }` is recorded as:

```json
{
  "url": "/account/pin?lang=[redacted]",
  "query": { "lang": "en" },
  "body": { "currentPin": "[redacted]", "newPin": "[redacted]", "device": "web" }
}
```

   `url` hides every query value; `query` keeps the values of keys that are not sensitive. A body over `maxBodyBytes`, by its `Content-Length` or as JSON after redaction, is left out and `data.bodyTruncated` holds its size.

3. Hash a value you need to match across events. The trail's `hash` paths run after `Audit` redacted the event and write an HMAC of the value: equal addresses give equal hashes. Set `audit.hashKey.secret` (32 characters or more), or each process draws its own key and hashes from two processes never match.

```ts sample
// the app's config file
export default {
  audit: {
    hashKey: { secret: process.env.AUDIT_HASH_SECRET },
    trails: {
      default: {
        hash: ['data.body.email'],
        mask: ['data.body.phone'],
      },
    },
  },
};
```

   `mask` writes `***`. Trail paths name each level: an array needs `*`, as in `data.body.contacts.*.email`.

## How it works

- `Audit` copies and redacts the request in `onBefore`, before the action runs; the request's own objects are never changed.
- `url` is the original URL with query values and sensitive route parameters replaced by `[redacted]`. A route parameter counts as sensitive by its name: `reset/:token` is recorded as `reset/[redacted]`.
- A body that is not an object or an array (text, XML) has no keys to redact by, so it is recorded as `[redacted]`.
- `data.error` holds the error's `name` always, and its `message` only for an error not answered as a 500, cut to 200 characters. Find the message of a 500 in the `http` log by `data.requestId`.
- Headers and cookies are not recorded.
- The trail's `omit`, `mask` and `hash` run last, inside the audit service, on every event of that trail.

Details: [Redaction](../01-audit.md#redaction), [Masking](../../audit/01-trails-and-guarantees.md#masking).

## Variations

- **Leave out the body on every route.** `audit: { http: { includeBody: false } }`; a route that needs it sets `@Middleware(Audit, { includeBody: true })`.
- **Check the redaction in a test.** Register the in-memory store and point the trail at it, then read what a request recorded:

```ts
import { audit } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing'; // registers MemoryAuditStore

// in the test app's configuration: audit: { trails: { default: { store: 'MemoryAuditStore' } } }

await audit().flush(); // the default trail writes deferred
const [event] = MemoryAuditStore.events('default');
expect(event.data.body).to.deep.equal({ currentPin: '[redacted]', newPin: '[redacted]', device: 'web' });
```

  See [A fresh app per test](../../testing/recipes/01-fresh-app-per-test.md) for booting the app.

## Pitfalls

- `audit.http.redact` without `...DEFAULT_AUDIT_REDACT` drops `password`, `token` and the other defaults.
- Matching is by substring. A short entry hides more than you meant: `id` would redact `userId`, `paid` and `video`. Use specific words.
- A `hash` path on a key that `redact` already replaced hashes the constant `[redacted]`, so nothing can be matched. Leave that key out of `redact` and hash it on the trail.
- A route parameter that shares its segment with other text (`/:token.json`) is not found, and the URL keeps it. Give secrets a segment of their own.
- The message of a 4xx error is recorded. Do not put a secret into it: `new BadRequest('token abc123 expired')` writes the token to the trail.
- A multipart body (`@Form`, `@File`) is parsed after `Audit` ran, so it is never recorded. Record what matters with `audit().record()` in the action.

## See also

- [Audit: Redaction](../01-audit.md#redaction)
- [Trails and guarantees: Masking](../../audit/01-trails-and-guarantees.md#masking)
- [Audit the routes that change data](01-audit-the-routes-that-change-data.md)
- [Request storage and tracing](../../http/19-request-storage-and-tracing.md)
