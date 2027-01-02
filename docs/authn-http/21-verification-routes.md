# Verification routes

`AuthnVerificationController` serves the address verification flow of [`@spinajs/authn-local`](../authn-local/14-address-verification.md): a signed-in user asks for a verification mail, and the link in it is redeemed anonymously. The routes are on while an `AddressVerificationService` is registered, which importing `@spinajs/authn-local` does. Otherwise both answer 404. An application that does not want them [unregisters the service](../authn-local/14-address-verification.md#an-application-without-address-verification).

## How it works

### `POST /auth/verify/request`

1. While no `AddressVerificationService` is registered, the controller is not mounted, and its routes answer as a path no route serves (see [Route groups](07-route-groups.md#how-it-works)).
2. The route needs a session: 401 `unauthenticated` without one or with a pending (pre-MFA) session, 403 `session_required` for a token or key, 403 `impersonating` while impersonating.
3. `AddressVerificationService.requestVerification(identity, ctx)` runs for the session's account, with purpose `'request'` and the client ip.
4. It answers `202 { "Ok": true }` with `Cache-Control: no-store`, whether or not a mail goes out. A throttled request answers 429 `throttled` with `Retry-After`. The throttle is the `reset` flow, keyed on the account.

### `POST /auth/verify`

1. The body is `{ secret }`, at most 1024 characters. The caller may be anonymous.
2. `AddressVerificationService.redeemVerification(secret, ctx)` redeems it. The secret proves the account's address, or confirms a pending [email change](../authn-local/14-address-verification.md#email-change), which moves the account to the new address. `LocalAddressVerificationService` first counts the client ip in the `reset` throttle flow (an IPv6 client on its prefix), before it parses the secret. A refusal answers `429 throttled` with `Retry-After`.
3. A verified address and a confirmed change answer `200 { "Ok": true }`. Every refusal, a missing secret included, answers `400 { "error": "invalid_secret", "message": "the verification link is invalid or has expired" }`. The body is the same for every refusal. A body with any other key answers 400 `invalid_field`.

## Example

```http
POST /auth/verify HTTP/1.1
Content-Type: application/json

{ "secret": "WyJ1c2VyIiwiNmY5…In0.q8Zr…" }
```

## Important behaviour

- `authn.local.verify.url` is the page the mail links to. It reads the `token` query parameter and posts it here as `secret`.
- These routes do not log anyone in. With `authn.login.requireVerifiedAddress`, the next login succeeds.
