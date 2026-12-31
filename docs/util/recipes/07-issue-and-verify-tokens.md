# Issue and verify API keys and signed links

Give each client a random API key, store only its hash, and look it up on every request. Sign links (unsubscribe, download, e-mail confirmation) with an application key so nobody can forge or change them, and check the signature in constant time.

## When to use

- Machine clients authenticate with a long-lived key you issue once.
- A link in an e-mail must carry data (a user id, an expiry) that the server can trust without a database row.
- A config file holds a key or a token that you must parse strictly and compare safely.

## What you need

- Packages: `@spinajs/util` (the `@spinajs/util/crypto` subpath, Node only), `@spinajs/exceptions`
- A 32-byte application key in an environment variable, as hex, base64 or base64url. Generate one with `randomToken(32, 'hex')`.

## Steps

1. Parse the application key with `parseKeyMaterial`. It returns `null` for anything that is not exactly 32 bytes in one of the accepted forms; throw your own error that names the setting, never the value.
2. Issue an API key with `randomToken`, return it to the client once, and store `sha256(key)`.
3. Authenticate by hashing the presented key and looking the hash up.
4. Sign a link: encode the payload with `encodeB64url`, append `hmacSha256(appKey, body, 'base64url')`.
5. Verify a link: recompute the signature, compare with `timingSafeEqualStr`, then decode the body with the strict `decodeB64url`.

```ts sample
import { InvalidOption } from '@spinajs/exceptions';
import { decodeB64url, encodeB64url, hmacSha256, parseKeyMaterial, randomToken, sha256, taggedHash, timingSafeEqualStr } from '@spinajs/util/crypto';

function loadAppKey(text: string | undefined): Buffer {
  const key = parseKeyMaterial(text);
  if (!key) throw new InvalidOption('APP_KEY must be 32 bytes given as hex, base64 or base64url');
  return key;
}

process.env.APP_KEY ??= randomToken(32, 'hex');
const appKey = loadAppKey(process.env.APP_KEY);

const apiKeys = new Map<string, { owner: string }>();

function issueApiKey(owner: string): string {
  const key = `sk_${randomToken(32)}`;
  apiKeys.set(sha256(key), { owner });
  console.log(`issued API key ${taggedHash('api-key', key, 12)} to ${owner}`);
  return key;
}

function authenticate(presented: string): { owner: string } | undefined {
  return apiKeys.get(sha256(presented));
}

type LinkPayload = { userId: string; list: string; exp: number };

function signLink(payload: LinkPayload): string {
  const body = encodeB64url(JSON.stringify(payload));
  return `${body}.${hmacSha256(appKey, body, 'base64url')}`;
}

function verifyLink(token: string, now = Date.now()): LinkPayload | null {
  const [body, signature, ...rest] = token.split('.');
  if (!body || !signature || rest.length > 0) return null;
  if (!timingSafeEqualStr(signature, hmacSha256(appKey, body, 'base64url'))) return null;
  const json = decodeB64url(body);
  if (!json) return null;
  const payload = JSON.parse(json.toString('utf8')) as LinkPayload;
  return payload.exp > now ? payload : null;
}

const key = issueApiKey('billing-service');
console.log(authenticate(key), authenticate(`${key}x`));
// { owner: 'billing-service' } undefined

const link = signLink({ userId: 'u-42', list: 'news', exp: Date.now() + 7 * 86_400_000 });
const forged = signLink({ userId: 'u-42', list: 'news', exp: 0 }).split('.')[0] + '.' + link.split('.')[1];
console.log(verifyLink(link)?.userId, verifyLink(forged), verifyLink(link, Date.now() + 8 * 86_400_000));
// u-42 null null
```

## How it works

- `randomToken(bytes = 32, enc = 'base64url')` returns `bytes` bytes from the system random source, as unpadded base64url or hex. 32 bytes cannot be guessed, so a lookup by its SHA-256 is safe, and a leaked table holds no usable key.
- `sha256` and `hmacSha256` take strings as UTF-8 and return hex unless you pass `'base64url'` or `'buffer'`.
- `timingSafeEqualStr` compares in constant time; only the length can show in the timing, and both signatures here have the same length. `timingSafeEqualDigest` compares the SHA-256 of both sides, so neither the length nor the first differing byte shows.
- `decodeB64url` accepts exactly one text form per value and returns `null` for padding, the standard alphabet or stray bits. It never throws, so a malformed link fails the check instead of crashing the handler.
- `taggedHash(tag, value, len)` is a short fingerprint for logs. Anyone who knows the value can recompute it, so log fingerprints of random values only.
- A bad argument (a wrong type, an unknown encoding) throws `InvalidArgument`.

See [Crypto helpers](../14-crypto.md) for every function.

## Variations

- **Compare with configured tokens.** A token from a config file (a metrics scraper, a webhook secret) is compared with `timingSafeEqualDigest`, which hides its length too:

  ```ts sample
  import { timingSafeEqualDigest } from '@spinajs/util/crypto';

  const scraperTokens = (process.env.METRICS_TOKENS ?? 'token-a,a-longer-token-b').split(',');

  function canScrape(authorization: string | undefined): boolean {
    const presented = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    return scraperTokens.some((t) => timingSafeEqualDigest(presented, t));
  }

  console.log(canScrape('Bearer token-a'), canScrape('Bearer token'));
  // true false
  ```

- **Signed webhooks.** `signWebhook(secret, body)` gives the `Spinajs-Signature` header value that SpinaJS webhooks carry, with a timestamp against replays; see [Sign a webhook](../14-crypto.md#sign-a-webhook).
- **TOTP secrets.** `base32Encode(bytes)` writes the upper-case, unpadded base32 that authenticator apps read, and `base32Decode` reads it back strictly.
- **A key just for this process.** `processSecret()` returns a 32-byte key made on first use, for HMACs that never leave the process, such as throttle keys; see [Slow down password guessing](04-slow-down-password-guessing.md).

## Pitfalls

- **Comparing signatures with `===`.** A normal comparison stops at the first differing character, which leaks timing. Use `timingSafeEqualStr` or `timingSafeEqualDigest`.
- **Decoding before verifying.** Check the signature first, then decode: the body of an unverified link is attacker input.
- **Importing from the root.** The crypto helpers are not exported from `@spinajs/util`; import from `@spinajs/util/crypto`.
- **Quoting the rejected key in an error.** `parseKeyMaterial` returns `null` so you can word the error; name the setting, never its value.
- **Storing values keyed with `processSecret()`.** It changes on every restart, so anything stored with it can no longer be matched.
- **Hashing passwords with `sha256`.** It is fast by design; use a password hashing function for passwords. `sha256` fits random, high-entropy keys only.

## See also

- [Crypto helpers](../14-crypto.md)
- [Strings, functions and type guards](../13-strings-functions-and-type-guards.md)
- [Validate settings and input at startup](01-validate-settings-at-startup.md)
