# Crypto helpers

Hashing, constant-time comparison, strict base64/base64url/base32 codecs, random tokens, key parsing, encryption and webhook signatures.

They live in the Node-only subpath `@spinajs/util/crypto`, not in the package root, so the root never loads `node:crypto`:

```ts
import { sha256, randomToken, timingSafeEqualDigest } from '@spinajs/util/crypto';
```

## How it works

Data is a `BinaryInput`: a `Uint8Array`, or a string taken as its UTF-8 bytes. Digests are hex unless `enc` (`DigestEncoding`) says `'base64url'` or `'buffer'`. A bad argument (wrong type, unknown encoding, size out of range) throws `InvalidArgument`; the two encoders, `encodeB64url` and `base32Encode`, do not check theirs. The decoders never throw: they return `null` for anything but the one form they accept.

### Hashing and comparison

| Function | Behaviour |
| --- | --- |
| `sha256(data, enc = 'hex')` | SHA-256 as hex, base64url or a `Buffer` |
| `hmacSha256(key, data, enc = 'hex')` | HMAC-SHA-256; a string key is its UTF-8 bytes |
| `taggedHash(tag, value, len = 64)` | First `len` hex characters of SHA-256 of `` `${tag}\0${value}` ``: a fingerprint that cannot collide with another tag's, e.g. to log a session id whose plain SHA-256 is its storage key. `tag` must be non-empty and free of NUL; `len` is 1 to 64 |
| `timingSafeEqualStr(a, b)` | Constant-time comparison of the UTF-8 bytes; the length can still show in the timing. `false` for a non-string |
| `timingSafeEqualDigest(a, b)` | Compares the SHA-256 digests of both sides, so neither the length nor the first differing byte shows. Use it for secrets that differ in length, such as configured tokens. `false` for a value that is neither a string nor a `Uint8Array` |

### Encodings

| Function | Accepts |
| --- | --- |
| `encodeB64url(data)` / `decodeB64url(text)` | Unpadded base64url (RFC 4648 §5). The decoder refuses padding, the standard alphabet and non-zero unused bits, so every value has exactly one text form |
| `base32Encode(data, { pad })` / `base32Decode(text)` | RFC 4648 §6 base32. The encoder writes upper case, unpadded unless `pad: true`. The decoder takes upper case only, with no padding or exactly the padding the length needs, and zero unused bits |

### Random values and keys

| Function | Behaviour |
| --- | --- |
| `randomToken(bytes = 32, enc = 'base64url')` | `bytes` random bytes as unpadded base64url or hex |
| `processSecret()` | A 32-byte random key made on first use and kept for the life of the process, for keying in-process HMACs (throttle keys, audit fingerprints) when no secret is configured. Each call returns a copy |
| `parseKeyMaterial(text, bytes = 32)` | A key of exactly `bytes` bytes given as hex (either case), standard base64 (padded or not) or unpadded base64url; `null` for anything else, including a mix of the two base64 alphabets and non-zero unused bits |

### Encrypt a value

`CipherKeyRing` encrypts a text with AES-256-GCM, for a secret the application must read back. It holds the current key and earlier ones, so a key can be changed while old rows still decrypt.

| Function | Behaviour |
| --- | --- |
| `cipherKeyRingFrom(options, configPath)` | Builds a `CipherKeyRing` from `CipherKeyOptions`: `{ secret, previous? }`, each key in a form `parseKeyMaterial` accepts for 32 bytes. A missing or malformed key throws `InvalidOption` that names `configPath` and never the value. util reads no configuration: pass the options and the path you read them from |
| `ring.encrypt(context, plain)` | `{ enc, keyId }`, always under the current key and with a new random IV. `enc` is `v1.<iv>.<tag>.<ct>`, each part base64url |
| `ring.decrypt(context, enc, keyId)` | The plain text, with the key whose id is `keyId`. Throws `InvalidArgument` for an unknown key id, a malformed or changed text, or another context |
| `ring.currentKeyId` | The first 16 characters of base64url(SHA-256(key)), so one key has the same id in every form and process. It is all that JSON and `util.inspect` show of a ring |

`context` binds the cipher text to its place: it is authenticated but not stored, and `decrypt` needs the same text. Name the table, the column and the row. The ring does not check that two rows have different contexts; that is up to you. Join the parts with a separator that at most one of them can contain, or `a|b` and `c` give the same text as `a` and `b|c`.

```ts sample
import { cipherKeyRingFrom, randomToken } from '@spinajs/util/crypto';

const oldKey = randomToken(32, 'hex');
const ring = cipherKeyRingFrom({ secret: oldKey }, 'app.secrets.encryptionKey');
const { enc, keyId } = ring.encrypt('shop_credentials.ValueEnc|42|smtp', 'an-smtp-password');

const rotated = cipherKeyRingFrom({ secret: randomToken(32, 'hex'), previous: [oldKey] }, 'app.secrets.encryptionKey');
console.log(rotated.decrypt('shop_credentials.ValueEnc|42|smtp', enc, keyId), keyId === rotated.currentKeyId);
// an-smtp-password false
```

[Keep a secret in a table](recipes/08-keep-a-secret-in-a-table.md) shows the columns, the service and the rotation.

### Sign a webhook

`signWebhook(secret, body, now = Date.now())` returns the value of the signature header SpinaJS webhooks carry: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. `WEBHOOK_SIGNATURE_HEADER` is the header's name, `Spinajs-Signature`. `now` is a `Date` or milliseconds. An empty or non-string `secret` throws `InvalidArgument`.

`postSignedWebhook({ url, secret, timeoutMs }, body)` POSTs a JSON text with that header and resolves to `{ ok, status }` of the answer. It follows no redirect, so a redirect is an answer with `ok: false`, and it drops the body of the answer. A network error, or no answer within `timeoutMs`, throws. The message of that error can repeat the URL, which may carry a token: log its class, and `webhookOrigin(url)`, the origin alone (`invalid-url` for a text that is no URL).

`@spinajs/authn-http` and `@spinajs/authz-http` send their [webhooks](../authn-http/20-webhooks.md) with it. Use it for your own, so a receiver checks them all with one function:

```ts sample
import { errorClassOf } from '@spinajs/exceptions';
import { postSignedWebhook, webhookOrigin } from '@spinajs/util/crypto';

export async function sendWebhook(url: string, secret: string, event: object): Promise<boolean> {
  try {
    const { ok } = await postSignedWebhook({ url, secret, timeoutMs: 5_000 }, JSON.stringify(event));
    return ok;
  } catch (err) {
    console.warn(`webhook to ${webhookOrigin(url)} failed: ${errorClassOf(err)}`);
    return false;
  }
}
```

util has no verifying function. The receiver recomputes the HMAC over the raw body, compares it in constant time and refuses an old `t`, so a captured request cannot be replayed later: see [Check the signature in the receiver](../authn-http/20-webhooks.md#check-the-signature-in-the-receiver).

### Compare a presented token with configured ones

```ts sample
import { parseKeyMaterial, taggedHash, timingSafeEqualDigest } from '@spinajs/util/crypto';
import { InvalidOption } from '@spinajs/exceptions';

const configured = ['svc-token-1', 'a-longer-svc-token-2'];

function matches(presented: string): boolean {
  // `some` stops early, which only reveals which entry matched, not the token
  return configured.some((t) => timingSafeEqualDigest(presented, t));
}

const key = parseKeyMaterial(process.env.APP_KEY ?? '');
if (!key) {
  throw new InvalidOption('APP_KEY must be 32 bytes given as hex, base64 or base64url');
}

console.log(matches('svc-token-1'), taggedHash('app:log', 'session-123', 16));
```

## Important behaviour

- Nothing here is exported from `@spinajs/util`; import from `@spinajs/util/crypto`.
- `processSecret()` is per module copy: a process that loads two copies of the module gets two different secrets. Values keyed with it do not survive a restart, so never store them.
- `parseKeyMaterial` returns `null` rather than throwing, so the caller words the error for its own config key. Do not put the rejected value in that message.
- `CipherKeyRing` refuses an empty plain text with `InvalidArgument`. Store no row, or `NULL`, for a secret that is not set.
- `taggedHash` output is a fingerprint, not a MAC: anyone who knows the input can recompute it. Use `hmacSha256` under a secret when the input is guessable.

## Related

- [Strings, functions and type guards](13-strings-functions-and-type-guards.md): the non-crypto string helpers.
- [`@spinajs/exceptions`](../exceptions/README.md): `InvalidArgument`, thrown for a bad argument.
