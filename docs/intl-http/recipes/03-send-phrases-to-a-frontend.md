# Send the phrase table to a single-page app

A browser app shows the same labels and messages as the server, in the user's language. Serve the phrase table `@spinajs/intl` already loaded, pick the language with `@Lang()`, and let the app send `x-lang` on its API calls so server answers come back in the same language.

## When to use

- A React, Vue or Angular frontend should reuse the server's `locales/*.json` instead of keeping its own copy.
- The app needs the list of available languages for a language picker.
- API error messages translated on the server must match the language the app shows.

## What you need

- Packages: `@spinajs/intl-http`, `@spinajs/intl`, `@spinajs/http`, `@spinajs/di`
- Phrase files loaded by `Intl`, as in [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md).
- A controller module loaded by `@spinajs/http`, as in [Build a JSON API](../../http/recipes/01-build-a-json-api.md).

## Steps

1. Add a controller with two actions: the languages listed in `intl.locales`, and the table of one language.

```ts sample
import { Config } from '@spinajs/configuration';
import { Autoinject } from '@spinajs/di';
import { BasePath, BaseController, Get, Ok } from '@spinajs/http';
import { Intl } from '@spinajs/intl';
import { Lang } from '@spinajs/intl-http';

type PhraseTable = Record<string, string | Record<string, string>>;

@BasePath('i18n')
export class PhrasesController extends BaseController {
  @Autoinject()
  protected Intl!: Intl;

  @Config('intl.locales')
  protected Languages!: string[];

  // GET /i18n/languages -> ["en", "pl"]
  @Get()
  public languages() {
    return new Ok(this.Languages);
  }

  // GET /i18n/phrases?lang=pl -> { "Order %s shipped": "Zamówienie %s zostało wysłane", ... }
  // GET /i18n/phrases?lang=de -> 400, "Language not supported, allowed languages are en,pl"
  @Get()
  public phrases(@Lang(['en', 'pl']) lang: string) {
    const tables = this.Intl.Locales as Record<string, PhraseTable>;

    return new Ok(tables[lang] ?? {}, {
      Headers: [{ Name: 'Cache-Control', Value: 'public, max-age=3600' }],
    });
  }
}
```

2. In the browser app, load the table for the chosen language and send the same language on every API call. A sketch with `fetch`:

```ts
let language = localStorage.getItem('lang') ?? 'en';
let phrases: Record<string, unknown> = {};

async function useLanguage(lang: string) {
  const reply = await fetch(`/i18n/phrases?lang=${lang}`);
  phrases = await reply.json();
  language = reply.headers.get('Content-Language') ?? lang;
  localStorage.setItem('lang', language);
}

function t(phrase: string): string {
  const value = phrases[phrase];
  return typeof value === 'string' ? value : phrase;
}

function api(path: string, init: RequestInit = {}) {
  return fetch(path, { ...init, headers: { ...init.headers, 'x-lang': language } });
}
```

3. Call `useLanguage()` at start-up and from the language picker. `api('/orders')` now reaches the server with `x-lang: pl`, so `IntlHttpMiddleware` stores `pl` and everything translated on the server for that call, through `guessLanguage()`, is Polish too.

## How it works

- `Intl.resolve()` runs every `TranslationSource` once at boot and merges the results into `Intl.Locales`, keyed by locale: `{ en: {...}, pl: {...} }`. The controller sends one of those objects as it is.
- `@Lang(['en', 'pl'])` reads the language from `?lang=`, the `lang` cookie or the `x-lang` header, falls back to `intl.defaultLocale`, and answers `400` for a value outside the list. See [`@Lang()` route argument](../02-lang-route-argument.md).
- `IntlHttpMiddleware` adds `Content-Language` and `Vary: Cookie, X-Lang` to the reply: caches keep the answers of different languages apart, and the app can read which language it got.
- The `x-lang` header is the third source the middleware checks, after the query string and the cookie. A header set by the app is therefore overridden by a `lang` cookie, eg. one set by [Let users switch language and remember it](02-switch-and-remember-language.md): set both to the same value, or use only one.

For translating on the server inside those API calls, see [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md).

## Variations

- **Send only the frontend's phrases.** Every phrase file is public once served this way. Keep the app's phrases under one top-level key, eg. `"web": { "Save": "Zapisz" }` in `locales/pl.json`, and answer `tables[lang]?.web ?? {}`. Server code reads nested keys with `__l()` and `__h()`; `__()` reads flat keys only.
- **Language names for the picker.** Add `"language": { "name": "Polski" }` to each file; `this.Intl.__h('language.name')` follows the nested key and returns one object per loaded locale, eg. `[{ en: 'English' }, { pl: 'Polski' }]`.
- **A remembered choice.** Combine with [Let users switch language and remember it](02-switch-and-remember-language.md) to keep the choice in a cookie the server reads on every request, also for server-rendered pages.

## Pitfalls

- **Plural phrases are objects.** A `__n()` entry such as `"%d new messages": { "one": "...", "few": "...", "other": "..." }` comes through as an object. The app needs its own plural rules (the browser's `Intl.PluralRules`) to pick the form. See [Show counts with the right plural form](../../intl/recipes/02-plural-forms.md).
- **The table is loaded once.** `Intl.Locales` is filled when `Intl` resolves. Editing `locales/pl.json` changes the reply only after a restart.
- **A missing phrase falls back to the key.** The table holds only what the files define; `t()` above returns the phrase itself, while `__()` on the server tries `intl.defaultLocale` first. To find gaps before release, see [Find and handle missing translations](../../intl/recipes/05-handle-missing-translations.md).
- **The allow-list is fixed at decoration time.** `@Lang(['en', 'pl'])` does not follow `intl.locales`. Update both when you add a language, and keep `intl.defaultLocale` in the list or a request without a language answers `400`.
- **`Cache-Control: public` with a cookie.** `Vary: Cookie` makes a shared cache key on the whole cookie header. Request the table with `?lang=` from the app, and read [`Vary` and shared caches](../01-request-language.md#vary-and-shared-caches) before caching it on a CDN.

## See also

- [`@Lang()` route argument](../02-lang-route-argument.md)
- [Request language](../01-request-language.md)
- [Translation sources](../../intl/03-translation-sources.md)
- [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md)
