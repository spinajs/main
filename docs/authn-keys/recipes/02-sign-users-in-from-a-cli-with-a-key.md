# Sign users in from a CLI with a key

A command-line tool should not ask for the password on every run or keep it on disk. Let the user enrol a key once: the CLI makes a key pair, proves to the server that it holds the private half, and keeps it in a local file. Later runs sign a one-time challenge with that key and get a normal session.

## When to use

- A CLI, a desktop tool or a script on a developer's machine acts as a signed-in user.
- You want per-device credentials the user can list and revoke one by one at `GET /user/keys` and `DELETE /user/keys/:kid`.

## What you need

- Packages: `@spinajs/authn-keys`, `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/authn-orm` (it stores the challenges, see [single-use secrets](../../authn-orm/02-secret-store.md)), `@spinajs/authn-session` and an ORM driver.
- `keys-challenge` in `authn.strategies`, and an audience in `authn.keys.challenge.audience` or `authn.keys.assertion.audience`. Without an audience the key routes answer 404.

```ts
authn: {
  strategies: [
    { name: 'local', service: 'LocalPasswordStrategy' },
    { name: 'keys-challenge', service: 'KeyChallengeStrategy' },
  ],
  keys: {
    challenge: { audience: 'https://api.example.com', ttlSeconds: 60 },
  },
}
```

## Steps

1. Enrol a key once, from a fresh password login:
   - `POST /auth/login` gives a session cookie.
   - `POST /auth/keys/challenge` with `{ "purpose": "register" }` gives a challenge bound to this user.
   - The CLI makes an Ed25519 key pair and signs the challenge with `signChallenge`.
   - `POST /user/keys` sends the public JWK and the proof, and answers the key entry with its `kid`.

```ts sample
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { signChallenge } from '@spinajs/authn-keys/signer';

const API = 'https://api.example.com';

export interface DeviceKeyFile {
  readonly kid: string;
  readonly privateKeyPem: string;
}

/** Logs in with the password once, registers a new device key, and writes it to `keyPath`. */
export async function enrolDeviceKey(login: string, password: string, deviceName: string, keyPath: string): Promise<string> {
  const loggedIn = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, password }) });
  const summary = (await loggedIn.json()) as { MfaRequired?: string[] };
  if (loggedIn.status !== 200 || summary.MfaRequired) {
    throw new Error('password login failed or needs a second factor');
  }
  const cookie = loggedIn.headers.getSetCookie()[0]?.split(';')[0] ?? '';

  // A request that carries the session cookie must name its origin, or the CSRF guard refuses it.
  const session = { 'content-type': 'application/json', cookie, origin: API };
  const asked = await fetch(`${API}/auth/keys/challenge`, { method: 'POST', headers: session, body: JSON.stringify({ purpose: 'register' }) });
  const challenge = (await asked.json()) as { id: string; nonce: string };

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const { kty, crv, x } = publicKey.export({ format: 'jwk' });
  const signature = signChallenge(challenge, 'register', API, privateKey, 'EdDSA');

  const added = await fetch(`${API}/user/keys`, {
    method: 'POST',
    headers: session,
    body: JSON.stringify({ jwk: { kty, crv, x }, name: deviceName, proof: { challengeId: challenge.id, signature } }),
  });
  if (added.status !== 200) {
    throw new Error(`key not registered: ${added.status} ${await added.text()}`);
  }
  const { kid } = (await added.json()) as { kid: string };

  const file: DeviceKeyFile = { kid, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
  writeFileSync(keyPath, JSON.stringify(file), { mode: 0o600 });
  return kid;
}
```

2. Sign in with the key on every later run: ask for a `login` challenge for the `kid`, sign it, and send the signature to `POST /auth/keys/login`. The answer is the same as a password login: the principal summary and a session cookie.

```ts sample
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { signChallenge } from '@spinajs/authn-keys/signer';

const API = 'https://api.example.com';

/** Returns the `Cookie` header value of a new session for the user who enrolled the key in `keyPath`. */
export async function signInWithDeviceKey(keyPath: string): Promise<string> {
  const { kid, privateKeyPem } = JSON.parse(readFileSync(keyPath, 'utf8')) as { kid: string; privateKeyPem: string };
  const json = { 'content-type': 'application/json' };

  const asked = await fetch(`${API}/auth/keys/challenge`, { method: 'POST', headers: json, body: JSON.stringify({ purpose: 'login', kid }) });
  if (asked.status === 429) {
    throw new Error(`throttled, retry after ${asked.headers.get('retry-after')} s`);
  }
  const challenge = (await asked.json()) as { id: string; nonce: string };

  const signature = signChallenge(challenge, 'login', API, createPrivateKey(privateKeyPem), 'EdDSA');
  const login = await fetch(`${API}/auth/keys/login`, { method: 'POST', headers: json, body: JSON.stringify({ keyId: kid, challengeId: challenge.id, signature }) });
  const body = (await login.json()) as { MfaRequired?: string[] };
  if (login.status !== 200 || body.MfaRequired) {
    throw new Error(`key login failed: ${login.status}`);
  }
  return login.headers.getSetCookie()[0]?.split(';')[0] ?? '';
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as CLI
  participant H as authn-http
  participant R as KeyRegistry
  participant K as KeyChallengeStrategy
  C->>H: POST /auth/keys/challenge { purpose: register } + cookie
  H->>R: challenge for this user
  R-->>C: { id, nonce, expiresAt }
  Note over C: signs spinajs-key-register:nonce:audience with the new key
  C->>H: POST /user/keys { jwk, proof } + cookie
  H->>R: register (fresh auth, proof, uniqueness)
  R-->>C: key entry with kid
  Note over C,K: later runs
  C->>H: POST /auth/keys/challenge { purpose: login, kid }
  R-->>C: { id, nonce, expiresAt }
  C->>H: POST /auth/keys/login { keyId, challengeId, signature }
  H->>K: verify, redeem the challenge once
  K-->>C: session cookie
```

- The signed bytes are `spinajs-key-<purpose>:<nonce>:<audience>`. The purpose keeps a login signature from proving a registration, and the audience keeps another service from relaying your challenge. See [Challenge login](../04-challenge-login.md).
- A user's key always needs this proof of possession, whoever registers it. `POST /user/keys` also needs a fresh login, which the password login of step 1 gives. See [Key registry](../02-key-registry.md#register-defaultkeyregistryregisterreg-ctx).
- A key login is an interactive login: the core runs the MFA policy and starts a session, as for a password. Under the default MFA policy a key login asks for no second factor.

## Variations

- **Enrol from a session that is not fresh.** Add `reauthPassword` to the `POST /user/keys` body; the route checks it before it registers the key. See [Key routes](../../authn-http/15-key-routes.md).
- **A P-256 key.** Use `generateKeyPairSync('ec', { namedCurve: 'P-256' })`, send `{ kty, crv, x, y }`, and pass `'ES256'` to `signChallenge`. It writes the signature as IEEE P1363 `r || s`, as the server expects.
- **Sign with a hardware or OS key store.** The server only needs the raw 64-byte signature of the signing input, as unpadded base64url. `challengeSigningInput(challenge, purpose, audience)` gives the bytes to hand to the key store.
- **Revoke a lost laptop's key.** `DELETE /user/keys/:kid` from any session of the user. The key fails on its next login; sessions it already started stay until they end.

## Pitfalls

- **Reading the audience from the server's answer.** Keep it in the CLI's own configuration. A hostile service could otherwise pass on another service's challenge and get a valid signature for it.
- **Sending the session cookie without `Origin`.** The CSRF guard lets a request without `Origin` through only when it carries no session cookie, so the enrolment calls answer 403 `E_CSRF_ORIGIN`. See [CSRF origin guard](../../authn-http/04-csrf-origin-guard.md).
- **Waiting too long between challenge and answer.** A challenge lives `authn.keys.challenge.ttlSeconds` (120 by default). Ask for a new one per attempt.
- **Expecting a key login for a service.** Only `user` identities get sessions. A service signs each request instead, see [Let a service call your API with its own key](01-let-a-service-call-your-api-with-its-key.md).

## See also

- [Challenge login](../04-challenge-login.md)
- [Key routes](../../authn-http/15-key-routes.md)
- [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md)
- [Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md)
