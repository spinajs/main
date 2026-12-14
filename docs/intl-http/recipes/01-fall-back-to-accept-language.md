# Fall back to the browser's language when the user made no choice

`IntlHttpMiddleware` reads the query string, a cookie and an `x-lang` header, then falls back to `intl.defaultLocale`. It never reads `Accept-Language`. Subclass it so a first-time visitor gets the language of the browser, an explicit choice still wins, and only languages you translate are ever stored.

## When to use

- A visitor from Poland opens the site for the first time and should see Polish, not the default English.
- Links (`?lang=`), a remembered cookie and API clients (`x-lang`) must keep priority over the browser.
- A stale cookie or a hand-typed `?lang=xx` must not leave the request in a language with no phrase table.

## What you need

- Packages: `@spinajs/intl-http`, `@spinajs/intl`, `@spinajs/http`, `@spinajs/di`, `@spinajs/configuration`
- Phrase files for each language, as in [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md).
- Config keys `intl.locales` (the languages you translate), `intl.defaultLocale` and `intl.queryParameter`. See [Configuration](../01-request-language.md#configuration).

## Steps

1. List every language you have phrases for in `intl.locales`. This package does not read the key by itself; the middleware below does.

```js
export default {
  intl: {
    defaultLocale: 'en',
    locales: ['en', 'pl', 'de'],
    queryParameter: 'lang',
  },
};
```

2. Subclass `IntlHttpMiddleware`, override `detectLanguage(req)` and `varyHeaders()`, and unregister the default. Import the module from your app entry, before `HttpServer` resolves.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { ServerMiddleware } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { IntlHttpMiddleware } from '@spinajs/intl-http';

@Injectable(ServerMiddleware)
export class BrowserLanguageMiddleware extends IntlHttpMiddleware {
  @Config('intl.locales')
  protected Locales!: string[];

  protected detectLanguage(req: Request): string {
    // Throws InvalidArgument (400) for a malformed explicit value before anything else runs.
    const detected = super.detectLanguage(req);

    const name = this.LangQueryParameter;
    const explicit = req.query[name] || req.cookies?.[name] || req.headers[`x-${name}`];
    if (explicit && this.Locales.includes(detected)) {
      return detected;
    }

    // Without the header, acceptsLanguages() returns the first locale listed, not the best one.
    if (req.headers['accept-language']) {
      const best = req.acceptsLanguages(...this.Locales);
      if (best) {
        return best;
      }
    }

    return this.defaultLocale;
  }

  protected varyHeaders(): string[] {
    return [...super.varyHeaders(), 'Accept-Language'];
  }
}

// HttpServer mounts every ServerMiddleware it finds: without this both would run.
DI.unregister(IntlHttpMiddleware);
```

3. Start the app. Requests now resolve like this:

| Request | `req.storage.language` | Why |
| --- | --- | --- |
| `GET /?lang=de` | `de` | explicit and translated |
| `Cookie: lang=pl`, `Accept-Language: de` | `pl` | the cookie beats the browser |
| `Accept-Language: pl-PL,pl;q=0.9,en;q=0.8` | `pl` | `pl` is the best match among `intl.locales` |
| `Cookie: lang=xx`, `Accept-Language: de-DE` | `de` | `xx` has no phrase table, so the browser decides |
| `Accept-Language: fr-FR` | `en` | no match, `intl.defaultLocale` |
| no language at all | `en` | `intl.defaultLocale` |
| `GET /?lang=english` | `400 Bad Request` | longer than 5 characters, rejected by `super.detectLanguage()` |

Every reply also carries `Content-Language: <language>` and `Vary: Cookie, X-Lang, Accept-Language`.

## How it works

- `IntlHttpMiddleware.onBefore()` stores what `detectLanguage(req)` returns in `req.storage.language`. Overriding that one method changes the language seen by `guessLanguage()`, templates and translated models, and keeps the `Content-Language` header in step.
- `super.detectLanguage(req)` keeps the shipped rules: query, then cookie, then `x-<name>`, the 2 to 5 character check, and `intl.defaultLocale` when nothing is set.
- `req.acceptsLanguages(...)` is the Express content negotiation: it weighs the `q` values, matches `pl-PL` to `pl`, and returns `false` when nothing matches.
- `varyHeaders()` is called once, on the first reply. Adding `Accept-Language` tells shared caches that the answer now depends on it.
- `HttpServer` collects the whole `ServerMiddleware` list, so `DI.unregister(IntlHttpMiddleware)` is what removes the default. It matches by class name: give your subclass another name.

See [Request language](../01-request-language.md) for the full flow, and [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md) for reading the stored language in services.

## Variations

- **Keep the default middleware, refine its result.** Add a second `ServerMiddleware` with `Order = 2` that overwrites `storage.language` only when the request made no explicit choice. Use it when the rule depends on something else, eg. the host name. See [Refine the language with a second middleware](../03-custom-language-resolution.md#refine-the-language-with-a-second-middleware).
- **Same rules for `@Lang()`.** `LangArgument` re-reads the request and ignores this middleware. Inject the stored value with your own argument ([Inject the stored language](../03-custom-language-resolution.md#inject-the-stored-language)) or replace `LangArgument` the same way ([LangArgument: custom implementation](../02-lang-route-argument.md#langargument-custom-implementation)).
- **Reject instead of falling through.** To answer `400` for an explicit language you do not translate, throw `InvalidArgument` from `@spinajs/exceptions` in place of the fall-through. `@Lang(['en', 'pl', 'de'])` does the same for one action.

## Pitfalls

- **A value your override returns is not validated.** Only `super.detectLanguage()` checks the 2 to 5 characters. Return only values from `intl.locales` or `intl.defaultLocale`, as above.
- **`intl.defaultLocale` missing from `intl.locales`.** It is still the fallback, so keep it in the list or a cookie set to it falls through to the browser.
- **`Accept-Language` in `Vary` multiplies cached copies.** Browsers send many variants (`pl-PL,pl;q=0.9`, `pl`, `pl,en-US;q=0.7`). Put the language in the URL for pages a CDN caches. See [`Vary` and shared caches](../01-request-language.md#vary-and-shared-caches).
- **Registering the subclass `.as(IntlHttpMiddleware)`.** It adds to the list and leaves the default in place; call `DI.unregister(IntlHttpMiddleware)`.

## See also

- [Request language](../01-request-language.md)
- [Custom language resolution](../03-custom-language-resolution.md)
- [Let users switch language and remember it](02-switch-and-remember-language.md)
- [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md)
