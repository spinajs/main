# `@spinajs/intl`

Translates the phrases of a SpinaJS app. The `Intl` service loads phrase tables from JSON and JS files, or from a source of your own, and returns the text or the plural form for a locale. Global functions such as `__()` do the same.

## Install

```sh
npm install @spinajs/intl
```

The package needs `@spinajs/configuration` (for `intl.defaultLocale` and `system.dirs.locales`) and a logger implementation from `@spinajs/log`: import `@spinajs/log` once in your app. Without it, the file sources throw `this.Log.trace is not a function` as soon as they find a locale file.

## Features

| Feature | What it does |
| --- | --- |
| [Translating text](01-translating-text.md) | Translate a phrase into the current or a given locale, or into all loaded ones |
| [Plural forms](02-plural-forms.md) | Pick the form of a phrase that fits a number, by the rules of the locale |
| [Translation sources](03-translation-sources.md) | Load phrases from JSON and JS files, or write a source for a database or an API |
| [Request language](04-request-language.md) | Read the language of the current request; needs `@spinajs/intl-http` or your own store |
| [Custom `Intl` service](05-custom-intl-service.md) | Write your own `Intl` to change a rule or to use another translation engine |
| [Recipes](recipes/README.md) | Step-by-step guides, from the first phrase file to plurals and missing translations |

## Quick start

Put `en.json` and `pl.json` in a `locales` directory, list it in `system.dirs.locales`, and resolve `Intl`.

```ts sample
import '@spinajs/log';
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';

// locales/pl.json: { "hello %s": "witaj %s", "%d cats": { "one": "%d kot", "few": "%d koty", "other": "%d kotów" } }
class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      system: { dirs: { locales: [join(process.cwd(), 'locales')] } },
      intl: { defaultLocale: 'pl' },
    };
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);
  const intl = await DI.resolve(Intl);

  console.log(intl.__('hello %s', 'Anna')); // "witaj Anna"
  console.log(intl.__({ phrase: 'hello %s', locale: 'en' }, 'Anna')); // "hello Anna", from en.json
  console.log(intl.__n('%d cats', 3)); // "3 koty"
}

main();
```

## Not in this package

It does not detect the request language: [`@spinajs/intl-http`](../intl-http/README.md) writes it into the request store, and this package only reads it through `guessLanguage()`. It does not format numbers, dates or currencies; use the native ECMAScript `Intl` for that.

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): supplies `intl.*` and `system.dirs.locales`; this package ships its own `config/locales` file with the `intl` defaults.
- [`@spinajs/di`](../di/README.md): `Intl` is an `AsyncService` registered under the `Intl` key; sources are a [multi-implementation list](../di/06-multiple-implementations.md).
- [`@spinajs/intl-http`](../intl-http/README.md): `IntlHttpMiddleware` sets `req.storage.language` from the `lang` query parameter, cookie or `x-lang` header; `@Lang()` injects it into an action.
- [`@spinajs/intl-orm`](../intl-orm/README.md): `DbTranslationSource` adds phrases from the `IntlTranslation` model; `IntlQueryMiddleware` translates model queries to `guessLanguage()`.
- [`@spinajs/templates`](../templates/README.md), [`@spinajs/templates-pug`](../templates-pug/README.md), [`@spinajs/templates-handlebars`](../templates-handlebars/README.md): render with `guessLanguage()` and expose `__`, `__n`, `__l`, `__h` built from the `__translate*` helpers.
- [`@spinajs/electron`](../electron/03-renderer-services.md#intl-and-electronrendererintl): `ElectronRendererIntl`, a renderer-side `Intl` that forwards `__()` to main over IPC.
- [`@spinajs/cli`](../cli/07-cli-service.md): `Cli.translate()` uses the global `__` when it exists.
