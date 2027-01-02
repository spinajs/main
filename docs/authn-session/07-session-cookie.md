# Session cookie

The session cookie carries the raw session id to the browser. This package declares its settings, `authn.session.cookie`. The `SessionCookies` service of [`@spinajs/authn-http`](../authn-http/17-answers-and-response-extensions.md#the-session-cookie) writes it on login, MFA completion and role switch, reads it on every request and socket handshake, and clears it on logout.

## How it works

1. The name is `name` (default `ssid`), prefixed `__Host-` when `hostPrefix` is on.
2. Every other key except `hostPrefix` is a cookie option (`domain`, `path`, `priority` and others of express).
3. The security options are set over them: `HttpOnly`, the signature, `Secure` from the `secure` flag and `SameSite`.
4. With `hostPrefix` on, the cookie is `Secure`, has `Path=/` and no `Domain`, as browsers require for the prefix.
5. The cookie has no `Max-Age`: it ends with the browser session, and the server enforces the timeouts.

The cleared cookie has the same name and flags, an empty value and `Max-Age=0`.

### Flags and the app env

A flag (`hostPrefix`, `secure`) of `'auto'` or unset is on unless the app env is development or test. `true` or `'true'` turns it on, `false` or `'false'` turns it off.

The env is the one the configuration resolved from `--env`, `APP_ENV` or `NODE_ENV`. When none of them was set, the env counts as production. It is read once, at boot.

| App env | `'auto'` flags | Cookie |
| --- | --- | --- |
| `development`, `test` | off | `ssid`, not `Secure`, `HttpOnly`, `SameSite=Strict` |
| any other, or none named | on | `__Host-ssid`, `Secure`, `Path=/`, `HttpOnly`, `SameSite=Strict` |

### The signing secret

`http.cookie.secret` signs the cookie. The boot of an app with `@spinajs/authn-http` fails with `InvalidOption` when:

- the secret is missing or empty;
- the secret is the public one `@spinajs/http` ships, and the env is not development or test.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.cookie.name` | string | `'ssid'` | non-empty | Base name, before any `__Host-` prefix |
| `authn.session.cookie.hostPrefix` | boolean or string | `'auto'` | `true`, `false`, `'true'`, `'false'`, `'auto'` | Emit `__Host-<name>`; forces `Secure`, `Path=/` and no `Domain` |
| `authn.session.cookie.secure` | boolean or string | `'auto'` | `true`, `false`, `'true'`, `'false'`, `'auto'` | The `Secure` flag; ignored (always on) while `hostPrefix` is on |
| `authn.session.cookie.sameSite` | string or boolean | `'strict'` | `true`, `false`, `strict`, `lax`, `none` in any letter case | The `SameSite` attribute: `true` is `strict`, `false` sends none |
| `authn.session.cookie.<other>` | any | | express cookie options | `domain`, `path`, `priority` and others pass through to express. `httpOnly`, `signed` and `maxAge` cannot be changed |
| `http.cookie.secret` | string | `'1234adreewD'` (public) | non-empty; not the public default outside development and test | Signs the cookie; owned by [`@spinajs/http`](../http/20-cookies.md#configuration) |

```ts
authn: {
  session: {
    cookie: { name: 'shop_sid', hostPrefix: 'auto', secure: 'auto', sameSite: 'lax' },
  },
},
http: {
  cookie: { secret: process.env.COOKIE_SECRET },
},
```

## Important behaviour

- **No production env, production cookie.** A deployment that names no env gets `Secure` and `__Host-`, and the public secret fails boot. Only an env source that names development or test relaxes them.
- **`secure: false` alone does not relax the cookie** while `hostPrefix` resolves on. For plain http on localhost, name the env (`APP_ENV=development`).
- **The cookie value is the raw id**, the bearer credential of the session. The store holds only its hash.
- **The cleared cookie is unsigned**, with an empty value and the same name, path and flags, so the browser replaces and drops the signed one.
- **`sameSite: 'none'` needs a CSRF defence**: `@spinajs/authn-http` does not start without one outside development and test.

## Best practices

- Set `http.cookie.secret` from a secret source in every deployment, and set `APP_ENV` or `NODE_ENV` explicitly.
- Keep `sameSite: 'strict'`. `'lax'` also sends the cookie on top-level navigations from other sites; choose it only when such a navigation must arrive signed in.
- Leave `hostPrefix` on outside development: it stops a sibling subdomain from planting a session cookie.

## Patterns and antipatterns

```ts
// Don't: hand-build the cookie; a missing flag or a forgotten prefix slips through
res.cookie('ssid', handle.id, { httpOnly: true });

// Do: inject SessionCookies of @spinajs/authn-http and answer with its cookie
return new Ok(body, { Coockies: [this.Cookies.set(handle)] });
```

## Related

- [Answers and response extensions](../authn-http/17-answers-and-response-extensions.md#the-session-cookie): the `SessionCookies` service.
- [`@spinajs/http`](../http/20-cookies.md): cookie parsing and signing with `http.cookie.secret`.
- [Environments](../configuration/02-environments.md): how the app env is resolved.
- [Configuration and boot checks](../authn/13-configuration-and-boot-checks.md#app-env): the rule that an unnamed env is production.
