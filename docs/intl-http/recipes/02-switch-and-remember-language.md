# Let users switch language and remember it

`IntlHttpMiddleware` reads the language on every request but never writes it back. Add a small server middleware that turns a `?lang=` link into a cookie: one click on "Polski" switches the page, and every later request, without the parameter, stays in Polish.

## When to use

- Server-rendered pages have a language switcher made of plain links (`?lang=pl`, `?lang=en`).
- The choice must survive navigation and browser restarts, without a user account.
- A shared link with `?lang=` should switch the reader's language too.

## What you need

- Packages: `@spinajs/intl-http`, `@spinajs/http`, `@spinajs/di`, `@spinajs/configuration`
- Config keys `intl.queryParameter` (the parameter and cookie name, default `'lang'`) and `intl.locales` (the languages you translate). See [Configuration](../01-request-language.md#configuration).
- The cookie parser on (`http.bodyParsers.cookies.enabled`, `true` by default), so the cookie is read back.

## Steps

1. Add a `ServerMiddleware` with an `Order` above `1`, so a request `IntlHttpMiddleware` rejects never reaches it. In `onAfter()`, set the cookie when the request switched language through the query string.

```ts sample
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { ServerMiddleware } from '@spinajs/http';
import type { IReplyContext } from '@spinajs/http';
import '@spinajs/intl-http';

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

@Injectable(ServerMiddleware)
export class RememberLanguageMiddleware extends ServerMiddleware {
  @Config('intl.queryParameter')
  protected LangQueryParameter!: string;

  @Config('intl.locales')
  protected Locales!: string[];

  constructor() {
    super();
    this.Order = 2;
  }

  public onAfter({ req, res, storage }: IReplyContext): void {
    const name = this.LangQueryParameter;
    const fromLink = req.query[name];

    if (typeof fromLink !== 'string' || fromLink !== storage.language || !this.Locales.includes(fromLink)) {
      return;
    }

    if (req.cookies?.[name] !== fromLink) {
      // Not signed and not httpOnly: the middleware reads only plain cookies, and page scripts may read the choice.
      res.cookie(name, fromLink, { maxAge: ONE_YEAR_MS, httpOnly: false, sameSite: 'lax', path: '/' });
    }
  }
}
```

2. Import the module from your app entry, before `HttpServer` resolves.
3. Render the switcher as links that keep the user on the current page. In Pug, for one:

```pug
nav
  a(href='?lang=en') English
  a(href='?lang=pl') Polski
```

4. Click "Polski": the reply to `GET /offers?lang=pl` is in Polish and carries `Set-Cookie: lang=pl`. The next `GET /offers` reads the cookie and stays in Polish. Clicking "English" overwrites it.

```mermaid
sequenceDiagram
  participant B as Browser
  participant I as IntlHttpMiddleware (Order 1)
  participant R as RememberLanguageMiddleware (Order 2)
  participant A as Controller action
  B->>I: GET /offers?lang=pl
  I->>I: storage.language = 'pl' from the query
  I->>A: action renders in Polish
  A-->>R: onAfter() with the reply
  R-->>B: 200, Content-Language pl, Set-Cookie lang=pl
  B->>I: GET /offers with Cookie lang=pl
  I->>I: storage.language = 'pl' from the cookie
  I->>A: action renders in Polish
  A-->>B: 200, Content-Language pl, no Set-Cookie
```

## How it works

- `IntlHttpMiddleware.onBefore()` (`Order = 1`) takes the query parameter first, so `storage.language` equals the `?lang=` value when the link carried one. A malformed value answers `400` from `IntlHttpMiddleware`, and a middleware with a higher `Order` is then never entered, so it never stores junk.
- `HttpServer` mounts every `ServerMiddleware` in ascending `Order`. A middleware without `onBefore()` counts as entered, so its `onAfter()` runs for every framework reply (success, error, early answer) before it is sent, while `res` still accepts headers.
- Comparing with `storage.language` keeps the cookie in step with what the page was rendered in, also when a subclass such as [the `Accept-Language` fallback](01-fall-back-to-accept-language.md) changes the rules.
- `IntlHttpMiddleware` reads `req.cookies[<name>]` on every later request: no session and no database.

See [Request language](../01-request-language.md#how-it-works) for the detection order and the `onAfter` rules.

## Variations

- **Switch from an API call.** A single-page app or a settings form calls an endpoint instead of following a link. Use `@Lang([...])` to refuse unsupported languages and set the cookie with the `Coockies` option of `Ok`: see [Let users switch language and remember it](../01-request-language.md#let-users-switch-language-and-remember-it). The same cookie is read here.
- **Store the choice on the user.** For signed-in users, also save the language on their profile, and read it back in a refining middleware with `Order` above `1` when the request carries no explicit choice. See [Refine the language with a second middleware](../03-custom-language-resolution.md#refine-the-language-with-a-second-middleware).

## Pitfalls

- **Cookie defaults do not apply.** `res.cookie()` called here skips `http.cookie.options`; only cookies passed through a response's `Coockies` option get them. Pass `secure: true` and any `domain` yourself.
- **A signed cookie is ignored.** `IntlHttpMiddleware` reads `req.cookies`, not `req.signedCookies`. The language is a preference, not a credential.
- **Static files get no cookie.** `onAfter()` runs for framework replies only, not for files served by the static middleware. Put the switcher links on pages served by controllers.
- **The cookie changes cached pages.** `IntlHttpMiddleware` adds `Vary: Cookie`; with a cookie on every visitor, a shared cache keeps one copy per visitor. See [`Vary` and shared caches](../01-request-language.md#vary-and-shared-caches).

## See also

- [Request language](../01-request-language.md)
- [`@Lang()` route argument](../02-lang-route-argument.md)
- [Fall back to the browser's language when the user made no choice](01-fall-back-to-accept-language.md)
- [Render a template](../../templates/recipes/01-render-a-template.md)
- [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md)
