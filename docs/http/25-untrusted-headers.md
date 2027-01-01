# Untrusted request headers

Every request header comes from the client. This page lists the headers the framework reads, by package, and what it does with each value before it uses it. Use it to review an app, and as a model for the headers you read yourself: with [`strictHeader`](22-header-and-cookie-helpers.md#reading-an-untrusted-header), or with a strict parse of the header's grammar.

## How it works

Node's HTTP parser (with `insecureHTTPParser` off, the default) runs before any framework code. It:

1. Answers 400 for a control character in a value (ESC, NUL, DEL; a tab is allowed), a space before the colon, a folded line, a repeated or non-numeric `Content-Length`, `Content-Length` with `Transfer-Encoding`, and an HTTP/1.1 request without `Host`.
2. Answers 431 when the headers together pass `maxHeaderSize` (16 KiB by default).
3. Drops the spaces around a value and decodes its bytes as latin1.
4. Folds a repeated header in `req.headers`: `Cookie` is joined with `; `, `Set-Cookie` is an array, `Authorization`, `Proxy-Authorization`, `Host`, `Content-Type`, `User-Agent`, `Referer` and a few others keep the first copy only, and every other header is joined with `, `. `req.rawHeaders` keeps each copy.

So a header value never holds CR or LF and is never longer than 16 KiB. The code that reads it must still check the grammar, a tighter length where the value is stored or parsed, and a repeat that Node folded.

## Audit

### `@spinajs/http`

| Header | Read by | Treatment |
| --- | --- | --- |
| `Origin` | [CORS](16-cors.md) | Echoed in `Access-Control-Allow-Origin` only when it equals a configured origin. A repeated `Origin` (`a, b`) matches nothing. |
| `Access-Control-Request-Headers` | CORS | Without `allowedHeaders`, echoed entry by entry: only RFC 9110 field names, never `Forwarded` or `X-Forwarded-*`. |
| `Origin`, `Sec-Fetch-Site`, `Cookie` | [CSRF guard](23-csrf-guard.md), [same-origin guard](22-same-origin-guard.md) | `Origin` must parse as a bare origin, so a repeated or malformed one is refused. The rest are exact comparisons with configured or fixed values. |
| `X-Forwarded-For` | `RealIp` | Read right to left, only while the current address is a trusted proxy. An entry that is no IP address, or has an IPv6 zone id (`fe80::1%eth0`), stops the walk. See [Client IP](17-client-ip-and-trust-proxy.md). |
| `Host`, `X-Forwarded-Proto`, `X-Forwarded-Host` | `requestOrigin()` | The forwarded ones count only from a trusted peer, and the first value is taken. The guards pass the result through a strict origin parse. See [decisions](#decisions). |
| `traceparent`, `tracestate`, `baggage` | `TracingMiddleware`, `RequestId` | Parsed by the W3C propagators of OpenTelemetry. Only the parsed ids are logged and sent back. Treat baggage as client input. |
| `User-Agent` | Access log, `@UserAgent()` | Logged as a field, never as a part of the message template. The action gets it as sent. |
| `Content-Length` | [Body limits](15-server-middlewares.md) | Only for an early 413. The body parser still counts the bytes it reads. |
| `Content-Type`, `Content-Encoding`, `Accept-Encoding` | Body parsers, `@Consumes`, compression | Left to body-parser, formidable, type-is and compression. Limits count the decoded bytes. |
| `Cookie` | cookie-parser, `@Cookie()` | The first of a repeated name wins. A signed cookie is verified before the action gets it. |
| `Accept` | Content negotiation | `req.accepts()`; the result only picks an answer format. |
| `Range` | [`FileResponse`](10-responses.md#file-responses) | Left to `send`. Only the exact forms `bytes=-` and `bytes=-<digits>` are read first, sent once and at most 64 characters long. |
| `x-data-transform`, `x-error-transform` | Response transformers | Sent once and at most 256 characters, else no transformer matches. The 400 repeats the name only when it is an RFC 9110 token. |
| `Idempotency-Key` | [`@Idempotent`](26-idempotency.md) | One token or one quoted string of 1 to 255 characters, else 400. The stored key is a hash that also covers the route and the caller. |
| `Content-Digest` | `@ContentDigest()` | Parsed as a structured-field dictionary. |
| `x-bot-token`, `x-bot-verifier` | [Bot check](23-bot-check.md) | The token has 1 to 2048 characters. The verifier name must equal the check's verifier or its fallback. |
| any | `@Header()` | As Node folded it. `once`, `maxLength` and `pattern` add the strict read and answer 400. |
| `Referer`, all | `@Referer()`, `@HeadersField()` | Passed to the action as sent. |

The framework never turns on Express's `trust proxy`, so `req.ip` is the socket address and `req.hostname` comes from `Host`. Read the client address from `req.storage.realIp`.

### Authentication and authorization

| Package | Header | Treatment |
| --- | --- | --- |
| `authn-http` | `Authorization`, `Proxy-Authorization`, `authn.token.headerName` (`x-api-key`) | Sent more than once: 400 before any extractor runs, see [decisions](#decisions). Then an anchored token pattern. |
| `authn-http` | `Cookie` | The signature of the session cookie is verified. A bad one is logged as a hash only. |
| `authn-http` | `User-Agent` | Cut to 512 characters before it is stored on the session. |
| `authn-http` | `Origin`, `Sec-Fetch-Site` | The log line of a refused request holds a parsed origin, never the raw header. |
| `authn-http` | `Sec-Fetch-Mode`, `Accept` | Bounded by a schema. They only choose between a redirect and a JSON answer. |
| `authn-keys` | `Signature`, `Signature-Input` | At most 8192 characters each, then parsed with anchored patterns. |
| `authn-keys` | Headers a signature covers | The name must be a field name. A value with CR or LF, or a missing one, fails the signature. |
| `authn-oidc` | `Host`, `X-Forwarded-Proto`, `X-Forwarded-Host` | The result must parse as a bare origin. Used only when `authn.http.publicOrigin` is not set, see [decisions](#decisions). |
| `authn-oidc` | `Cookie`, `User-Agent`, `Accept`, `Sec-Fetch-*` | Node's limit for all headers together. They choose the answer and go into the session and the audit; the flow cookie is decoded strictly. The back-channel logout checks its `Content-Type` with `@Consumes`. |
| `authz-http` | The header of `authz.http.services` | At most 1024 characters, compared with every configured token as a digest in constant time. |
| `authz-http` | The share-link header or cookie | At most 512 characters before the resolver sees it. |

### Other packages

| Package | Header | Treatment |
| --- | --- | --- |
| `http-socket` | Credential headers of the handshake | Sent more than once: the handshake is refused with `invalid_argument`. |
| `http-socket` | `Origin`, `Host`, `Sec-Fetch-Site` | A listed origin or the same origin; `null` and `*` are refused. Without an `Origin`, a `cross-site` or `same-site` request is refused. |
| `http-socket` | `X-Forwarded-For` | Through the same `RealIp` as HTTP. |
| `tenancy-http` | `tenancy.http.header`, `Host`, `X-Forwarded-Host` | The tenant header is an untrusted proposal. `X-Forwarded-Host` counts only from a trusted peer. See [Tenant resolvers](../tenancy-http/01-tenant-resolvers.md). |
| `cache-http` | `If-None-Match`, `Cache-Control`, the `vary` headers | Compared with the stored tag, or part of the cache key. See [`cache-http`](../cache-http/README.md). |
| `intl-http` | `x-<intl.queryParameter>` | Only a string of 2 to 5 characters is a language. |
| `orm-http` | The headers `@AsModel` and `@FromModel` name | JSON that goes through the model's validation, or a bound query parameter. |
| `scheduler-http` | `Last-Event-ID` | 1 to 15 digits, else 400. |
| `upload`, `audit-http` | `Content-Length` | Only compared with a size limit. |

## Decisions

Where a strict parse is not enough, the framework behaves like this:

- **Host in OIDC redirect URIs.** A well-formed forged `Host` still gives a valid origin, and only the provider's exact match of the registered redirect URI stops it. Set `authn.http.publicOrigin`, or `redirectUri` on each provider, and no request header decides the URI; outside development and test the app logs a warning at boot until you do. A header that gives no valid origin answers 400 `E_OIDC_ORIGIN`, and no login starts. See [OIDC security](../authn-oidc/09-security.md).
- **First `X-Forwarded-Proto` and `X-Forwarded-Host` value.** `requestOrigin()` takes the first value from a trusted peer, as Express does. When the outer proxy appends instead of overwriting, the client chooses that value. Configure the outer proxy to overwrite both headers.
- **Repeats in `@Header()`.** Without `once`, `maxLength` or `pattern` the argument gets Node's folded value: `a, b`, or the first copy only.
- **IPv6 zone ids.** The zone id that Node adds to a link-local socket address is dropped. One in `X-Forwarded-For` ends the walk, and one in `http.trustProxy` fails the boot, so a zone id never reaches `realIp` or a throttle key.
- **A repeated bot token** reaches the provider as one joined token, which the provider refuses, so the check fails with `failed` and not with `missing`.
- **Repeated credential headers.** Which copy is the credential would be a guess, so the request is refused: 400 with the code `E_REPEATED_CREDENTIAL_HEADER` over HTTP, `invalid_argument` on a socket handshake. A request with an active session reads no credential header, so it is not refused. Other repeated headers reach the extractors joined with `, `, because an HTTP message signature covers the joined value.

## Best practices

- Read a header you add with `strictHeader(req, name, { maxLength, pattern })`, and give a `@Header()` argument `{ maxLength, pattern }` or `{ once: true }`.
- Treat `undefined` from `strictHeader` as a malformed value, not as an absent header, when absence has a meaning of its own.
- Do not repeat a header value in an answer unless it matched a strict grammar. Prefer a fixed message.
- Compare tokens as digests with `timingSafeEqual`, never with `===`.
- Do not put a header value into a log message template. Log it as a field.

## Related

- [Header and cookie helpers](22-header-and-cookie-helpers.md): `strictHeader`, `repeatedHeader`, `normalizeHeaders`, `parseBearer`, `parseCookieHeader`.
- [Route arguments](04-route-arguments.md): `@Header()` and its options.
- [Client IP and trusted proxies](17-client-ip-and-trust-proxy.md): `http.trustProxy` and `requestOrigin`.
- [CORS](16-cors.md): the preflight answer.
