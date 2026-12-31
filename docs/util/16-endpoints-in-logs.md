# Endpoints in logs

Helpers for a package that connects to a server named in its config (a collector, a broker, a mail server) and prints that server in log lines and error messages. They keep credentials out of logs, and keep a mis-typed host from sending them to the DNS servers. All are plain functions with no state.

```ts
import { InvalidArgument } from '@spinajs/exceptions';
import { hasBrokenUserinfo, isHostName, loggableEndpoint, loggableHost, loggableReason, redactSecrets } from '@spinajs/util';

// refuse a host before a resolver sees it
if (!isHostName(options.host)) {
  throw new InvalidArgument(`Connection ${name} has a host that is not a host name: set host to the server name or IP address alone`);
}
log.info({ server: loggableHost('smtp', options.host, options.port) }, 'Connecting to ${server}');

// a URL endpoint: print it without credentials, and redact the errors that quote it
log.error({ endpoint: loggableEndpoint(endpoint), reason: loggableReason(err, endpoint) }, 'Export to ${endpoint} failed: ${reason}');

// a credential configured apart from the URL
const reason = redactSecrets(loggableReason(err, endpoint), [options.login, options.password]);
```

| Function | Returns | Notes |
| --- | --- | --- |
| `loggableEndpoint(endpoint)` | Scheme, host, port and path of a URL | Userinfo, query and fragment are left out. A path segment longer than 16 characters or with characters other than `[A-Za-z0-9_.~-]` becomes `***`. A URL with no host (`apikey:…`, `mailto:…`) prints as `<scheme>://***`, a value that does not parse as `<not a URL>` |
| `loggableReason(error, endpoint)` | `Name: message` of an error, or the text of a thrown value. An `AggregateError` without a message, which Node gives when every address of a host refused, gives the messages of its errors | Every echo of `endpoint` (as written, normalized, percent-encoded, or cut short after 12 characters) becomes `loggableEndpoint(endpoint)`. Its user name, password, query values and token path segments of 4 or more characters, raw and decoded, become `***`. The userinfo of any other URL the message quotes (`https://user:pass@host`) becomes `***@`, and the values of its query and its fragment (of a `scheme://` URL) become `***`, parameter names kept (`https://idp/token?access_token=***&x=***`); punctuation right after such a URL is kept. Throws when the thrown value has no string form (`Object.create(null)`) |
| `hasBrokenUserinfo(url)` | `true` when a parsed URL has an `@` after its host | The user name or password held an unencoded `/`, `?` or `#`: the WHATWG parser and the legacy `url.parse()` read a different host, and the latter dials a piece of the password. An unencoded `@` in the query looks the same and counts too: it must be written `%40` |
| `isHostName(host)` | `true` for an IPv4 or IPv6 address (no brackets, a zone id allowed), or a non-empty name without `@ : / \ ? #` or whitespace | So `user:password@smtp.example.com`, `smtp://smtp.example.com`, `smtp.example.com:587` and `[::1]` are refused. An internationalised name and a trailing dot are accepted |
| `loggableHost(scheme, host, port?)` | `scheme://host:port`, an IPv6 host in brackets | The host is printed as written. A host that `isHostName` refuses prints as `<not a host name>` |
| `redactSecrets(text, secrets, mask = '***')` | `text` with each secret, as written and percent-encoded, replaced by `mask` | `undefined`, empty and shorter-than-4 secrets are skipped. The longest secret is replaced first, so a login that is part of the password leaves nothing readable |

## Related

- [Call an unreliable service](recipes/02-call-an-unreliable-service.md): `loggableEndpoint` and `loggableReason` in the hooks of a pipeline.
- [HTTP and network helpers](17-http-and-network-helpers.md): read the answers of such a server.
- [Error helpers](../exceptions/04-error-helpers.md): log the class of an error without its message.
