---
area: http
paths:
  - 'packages/http/src/headers.ts'
  - 'packages/http/src/accept-headers.ts'
  - 'packages/http/src/list-headers.ts'
  - 'packages/http/src/content-digest.ts'
  - 'packages/http/src/body-parser-*.ts'
  - 'packages/http/src/route-args/FromHeaderArg.ts'
  - 'packages/http/src/route-args/FromXml.ts'
  - 'packages/http/src/route-args/RequestContext.ts'
  - 'packages/http/src/route-args/RequestStreamArg.ts'
  - 'packages/http/src/route-args/ContentDigestArg.ts'
  - 'packages/http/src/route-args/limit-request-stream.ts'
imports:
  - '@spinajs/http'
  - '@spinajs/http-socket'
  - 'express'
  - 'http'
  - 'node:http'
symbols:
  - header
  - headers
  - rawHeaders
  - req.get
  - rawBody
  - authorization
  - Header
  - HeadersField
  - RawBody
  - RequestStream
  - ContentDigest
  - FromXml
  - strictHeader
  - strictHeaderReader
  - repeatedHeader
  - normalizeHeaders
  - parseBearer
  - parseCookieHeader
  - parseContentDigest
  - limitRequestStream
  - basicAuthHeader
  - retryAfterHeader
  - timingSafeEqual
  - createHmac
---

# HTTP reviewer: request headers and raw bodies

This file covers input that is read by hand or as it arrived: request headers in any code, the cookie header, unparsed bodies,
streams and digests. Checked values of an action and body limits belong to `arguments.md`, files and forms to `uploads.md`, the
client address to `client-and-bots.md`, headers as proof of identity to `guards.md`, cookies that are set to `responses.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, as it was before the pull request
- by feature, in `docs/http/`: `22-header-and-cookie-helpers.md`, `25-untrusted-headers.md`, `24-raw-body-and-digests.md`;
  "Strict headers" in `04-route-arguments.md` for `@Header()`

Before you look for breaks, list each header and each raw body that the change reads: where, with which call, and what the value
decides.

## Request headers

### HTTP-HEADER-01 (block): a header is read with a limit and only when it was sent once

**Why:** the client writes the headers. Node joins most repeated ones to `a, b` and shows only the first of others, so two parts
of a system can read two different values.
**Choices:** in an action `@Header('x-name', null, { maxLength, pattern })`, or `{ once: true }`. In a middleware, policy or
argument `strictHeader(req, name, { maxLength, pattern })`, or `strictHeaderReader(name, options)` once at the start. To refuse
a repeated credential `repeatedHeader(req, SINGLETON_CREDENTIAL_HEADERS)`. All headers, with repeated ones joined:
`normalizeHeaders(req)`.
**Find:** search the change for `req.headers`, `req.header(`, `req.get(`, `rawHeaders` and plain `@Header()`. Follow each value
to its use.
**Break:**
- a header that decides something (tenant, key, version, path, cache key, credential) is read in one of these plain ways;
- the pattern allows nested repeats such as `(a+)+`;
- `undefined` of `strictHeader()` is taken as "not sent" although "sent twice" or "too long" must be refused.
**Not a break:** a header that the framework has already read and checked. A list header such as `Accept`, read with the helper
that the package has for it.
**Lint covers:** `no-unchecked-client-address` for the address and the host of the client; the rule is in `client-and-bots.md`.
**Source:** `docs/http/25-untrusted-headers.md`, "Best practices"; `docs/http/22-header-and-cookie-helpers.md`,
"Reading an untrusted header".

    // bad: 'acme, other' when the client sends the header twice
    const tenant = req.headers['x-tenant'] as string;
    // good
    const tenant = strictHeader(req, 'x-tenant', { maxLength: 32, pattern: /^[a-z0-9-]{1,32}$/ });

### HTTP-HEADER-02 (block): a header value is not echoed, and a secret one is compared in constant time

**Why:** a repeated value puts text of the client into an answer or a log line. `===` on a token stops at the first wrong
character, and the time tells how much was right.
**Find:** follow each header value into answers, error messages, log calls and comparisons.
**Break:** the value is part of an exception message or of a log message text and not a field; a token, key or signature is
compared with `===`, `!==`, `includes()` or `startsWith()`; `timingSafeEqual` gets two buffers of different length, which
throws, and nothing checks the length or hashes both first.
**Not a break:** a value that matched a strict pattern of a few characters, such as a language or a version. The constant-time
compare of `@spinajs/util/crypto`.
**Source:** `docs/http/25-untrusted-headers.md`, "Best practices"; `.claude/skills/shared-helpers/SKILL.md`, the table of helpers.

### HTTP-HEADER-03 (block): a known header format is parsed and built by the shipped helper

**Why:** own parsers differ in the odd cases, such as a second cookie with the same name or a token with spaces, and then two
checks disagree.
**Choices:** `parseBearer()` for a bearer token, `parseCookieHeader()` for the cookies of a request that no parser read,
`basicAuthHeader()` for an outgoing login, `retryAfterHeader()` for `Retry-After`, `FIELD_NAME_PATTERN` for a header name from
configuration, `parseContentDigest()` for a digest. In an action a cookie is `@Cookie()`; a cookie that is set belongs to
`responses.md`.
**Find:** look for `split(' ')`, `split(';')`, `slice(7)`, `'Basic '` and regular expressions near a header.
**Break:** own code for one of these formats; a header name from configuration or a client that is used without
`FIELD_NAME_PATTERN`.
**Source:** `docs/http/22-header-and-cookie-helpers.md`, "Request headers" and "Outgoing headers".

## Raw bodies and digests

### HTTP-RAWBODY-01 (block): an unparsed body is read in the way that fits it, once

**Why:** a signature over the parsed body fails for a changed space or passes for a changed document. A body that a parser
already took answers 415, and a second reader gets nothing.
**Choices:**

| Way | Fits |
| --- | --- |
| `@RawBody()` | the exact bytes of a **JSON** body, for a webhook signature; `undefined` for other types |
| `@RequestStream({ maxBytes })` | a file or blob as the whole body, `application/octet-stream` |
| `@BodyField()` | the parsed body as one object |
| `@FromXml()` | an XML body; `null` without one, and no schema check |
| file arguments | multipart: `uploads.md` |

**Find:** look at what the route does with the bytes, and at which content type its clients send.
**Break:** a signature over `JSON.stringify(body)`; `@RawBody()` used without handling `undefined`, or for a type other than
JSON; `@RequestStream()` beside `@Body()`, a file argument or a second stream; the values of `@FromXml()` used without a check;
work on the parsed body before the signature is checked.
**Source:** `docs/http/04-route-arguments.md`, "Decorators"; `docs/http/24-raw-body-and-digests.md`, "How it works" and
"Important behaviour".

### HTTP-RAWBODY-02 (block): a request stream has a limit, and is read or closed on every path

**Why:** without `maxBytes` a client can send without end. An answer while the body is still arriving resets the connection, so
the client sees no answer. A half-written file stays when the copy fails.
**Find:** list each way out of the action: early `return`, each `throw`, a failed write. Ask at each one what happened to the
stream and to what was stored.
**Break:** `@RequestStream()` without `maxBytes`; an early answer or an error before the stream was read or destroyed; `pipe()`
without error handling where `pipeToClose()` of `@spinajs/fs` fits; the stored part is not removed after an error or a wrong
digest; the cleanup also removes a file that was there before.
**Not a break:** `destroy()` on the stream that came with `maxBytes`: it reads the rest off.
**Lint covers:** `no-unhandled-pipe` reports `.pipe()` only when it is written directly on `createReadStream(...)` or
`readStream(...)`. `wait-for-close` reports `pipeline()` into, and `'finish'` of, a `writeStream(...)` of the file system. A
`pipe()` of the stream argument is yours.
**Source:** `docs/http/24-raw-body-and-digests.md`, "Important behaviour" and "Best practices".

    // bad: the client gets a reset connection, not the 409
    public async store(@Param() name: string, @RequestStream({ maxBytes: MAX }) body: Readable) {
      if (await this.Backups.exists(name)) throw new ResourceDuplicated('backup exists');
    // good
      if (await this.Backups.exists(name)) { body.destroy(); throw new ResourceDuplicated('backup exists'); }

### HTTP-RAWBODY-03 (block): a digest header is compared with the bytes that were read

**Why:** `@ContentDigest()` only parses the header. Without a comparison a broken or changed file is stored as correct.
**Find:** follow the digest argument to a comparison with a hash of the same bytes, such as `DigestStream`.
**Break:** the argument is not used after it is declared; the route must check the content, and `required: true` or `algorithms`
is missing, so a client can send none or one that the code does not compute; the answer is a success before the comparison.
**Source:** `docs/http/24-raw-body-and-digests.md`, "Important behaviour" and "Best practices".

## Changes inside the package

This rule is for a pull request that makes a `@spinajs` package read a header.

### HTTP-HEADER-20 (fix): a header that the framework starts to read is listed in the audit page

**Why:** that page is the list against which each parser is checked for repeats, length and trust. A header that is missing
there is not checked.
**Find:** search the changed `src/` for a header name that `docs/http/25-untrusted-headers.md` does not have.
**Break:** a new read without a row in the "Audit" section; a row that says a different limit than the code.
**Source:** `packages/http/CLAUDE.md`, "Invariants".

## Features without a rule

- `@UserAgent()`, `@Referer()`, `@AcceptType()`, `@HeadersField()`: the first three have no options. How the class of a whole
  part is checked is in `arguments.md`, `HTTP-ARG-01` and `HTTP-ARG-09`.
- `@Cookie()`: signed cookies as proof are in `guards.md`.
- `hostPrefixedCookie()`, `clearCookie()` and the public cookie secret: belong to `responses.md`.
- `http.bodyLimits`: in `arguments.md`, `HTTP-ARG-10`.
- the details of the `Content-Digest` grammar: `parseContentDigest()` owns them, and the docs page lists them.
- a bad `maxLength`, `pattern` or `maxBytes`: the class fails to load with a clear error.
- IP ranges (`parseCidr`, `cidrMatcher`): belong to `client-and-bots.md`.
