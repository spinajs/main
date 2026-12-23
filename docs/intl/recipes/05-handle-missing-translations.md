# Find and handle missing translations

New phrases reach the code before the translators finish, and by default a Polish user then sees the raw English key. Catch the gaps before release with a coverage check over `intl.Locales`, and at runtime fall back to the default language and log each missing phrase once.

## When to use

- You want a CI step or a boot check that lists phrases missing per language.
- A missing phrase should show the default-language translation, not the key.
- You want a log of the phrases users actually hit without a translation.

## What you need

- Packages: `@spinajs/intl`, `@spinajs/di`, `@spinajs/log` (plus the setup from [Translate your app into several languages](01-translate-your-app.md))
- A reference locale with every phrase, usually `intl.defaultLocale`. When your keys are English phrases, keep a complete `en.json` anyway: it is the list the check compares against.

## Steps

1. **Check coverage.** After `Intl` resolves, compare every table in `intl.Locales` with the reference table. For plural phrases, also check that every plural category of the language is there; the ECMAScript `Intl.PluralRules` lists them.

```ts sample
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Intl, defaultLanguage } from '@spinajs/intl';

type PhraseTable = Record<string, unknown>;

function missingPhrases(intl: Intl): string[] {
  const tables = intl.Locales as Record<string, PhraseTable>;
  const reference = defaultLanguage();
  const expected = Object.keys(tables[reference] ?? {});
  const problems: string[] = [];

  for (const [locale, table] of Object.entries(tables)) {
    // `Intl` here is the SpinaJS service; the ECMAScript one is on globalThis.
    const categories = new globalThis.Intl.PluralRules(locale).resolvedOptions().pluralCategories;

    for (const phrase of expected) {
      const value = table[phrase];
      if (value === undefined) {
        problems.push(`${locale}: missing "${phrase}"`);
      } else if (typeof value === 'object' && value !== null) {
        const absent = categories.filter((c) => !(c in value));
        if (absent.length > 0) {
          problems.push(`${locale}: "${phrase}" has no ${absent.join(', ')}`);
        }
      }
    }
  }

  return problems;
}

async function main() {
  const intl = await DI.resolve(Intl);
  const problems = missingPhrases(intl);

  problems.forEach((p) => console.warn(p));
  // pl: missing "Your daily digest"
  // pl: "%d new messages" has no few, many

  process.exitCode = problems.length > 0 ? 1 : 0;
}

main();
```

2. **Fall back at runtime.** Subclass `SpineJsInternationalizationFromJson` and send every phrase the requested locale lacks to the default locale. Override `__()` and `__n()`; the globals, the `__translate*` helpers and template engines all go through them.
3. Log each missing phrase once with the inherited `this.Log`, and keep the list for a status endpoint or a test.
4. Register the subclass under `Intl` before the first `DI.resolve(Intl)`.

```ts sample
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { IPhraseWithOptions, Intl, SpineJsInternationalizationFromJson, defaultLanguage } from '@spinajs/intl';

class FallbackIntl extends SpineJsInternationalizationFromJson {
  public readonly Missing = new Map<string, Set<string>>();

  public __(text: string | IPhraseWithOptions, ...args: any[]): string {
    return super.__(this.withFallback(text), ...args);
  }

  public __n(text: string | IPhraseWithOptions, count: number): string {
    return super.__n(this.withFallback(text), count);
  }

  private withFallback(text: string | IPhraseWithOptions): string | IPhraseWithOptions {
    if (!text) {
      return text;
    }

    const phrase = typeof text === 'string' ? text : text.phrase;
    const locale = typeof text === 'string' ? this.CurrentLocale : text.locale;
    const tables = this.Locales as Record<string, Record<string, unknown> | undefined>;

    if (tables[locale]?.[phrase] !== undefined) {
      return text;
    }

    this.reportMissing(locale, phrase);
    return { phrase, locale: defaultLanguage() };
  }

  private reportMissing(locale: string, phrase: string) {
    const phrases = this.Missing.get(locale) ?? new Set<string>();
    if (!phrases.has(phrase)) {
      phrases.add(phrase);
      this.Missing.set(locale, phrases);
      this.Log.warn({ phrase, locale }, 'Missing translation for "${phrase}" in ${locale}');
    }
  }
}

DI.register(FallbackIntl).as(Intl);

async function main() {
  const intl = (await DI.resolve(Intl)) as FallbackIntl;

  // pl.json lacks the phrase, en.json has it: the English translation is shown and logged once.
  console.log(intl.__({ phrase: 'Your daily digest', locale: 'pl' }));
  // No de table at all: the plural phrase comes from en instead of printing the raw object.
  console.log(intl.__n({ phrase: '%d new messages', locale: 'de' }, 3));

  console.log([...intl.Missing].map(([locale, phrases]) => `${locale}: ${phrases.size}`));
}

main();
```

## How it works

- `intl.Locales` holds every table after `Intl.resolve()`, keyed by locale, with flat phrase keys and plural objects as values. The check reads only that, so it works for files, your own sources and the database source of `@spinajs/intl-orm` alike.
- The default `__()` falls back to `CurrentLocale` only when a locale has no table at all; a table without the phrase returns the key. `FallbackIntl` rewrites the phrase to `{ phrase, locale: defaultLanguage() }` before the default lookup runs, so the default formatting and plural rules still apply.
- The default `__n()` calls `this.__()` for non-plural phrases, so the override of `__()` covers that path too.
- A registration under `Intl` made after `@spinajs/intl` is imported wins, because a single resolve takes the last registration.

See [Translating text](../01-translating-text.md#important-behaviour) for the default fallback rules and [Custom `Intl` service](../05-custom-intl-service.md) for what else you can override.

## Variations

- **Fail the boot instead of a CI step.** Call `missingPhrases()` in your startup code and throw when a release build finds gaps.
- **Pseudo-localisation for QA.** Implement `Intl` from scratch so every phrase renders with accents and brackets, and untranslated or truncated text stands out. See [Replace: a pseudo-localisation `Intl` for UI testing](../05-custom-intl-service.md#replace-a-pseudo-localisation-intl-for-ui-testing).
- **Test without locale files.** Register an in-memory `Intl` subclass in the test and call `DI.clearCache()` afterwards. See [Translate in a test without locale files](../05-custom-intl-service.md#translate-in-a-test-without-locale-files).

## Pitfalls

- **Overriding only `__()`.** Plural phrases go through `__n()` and keep the default behaviour; override both.
- **Registering after `Intl` resolved.** The singleton is cached and `DI.get(Intl)` keeps returning the old instance. Register during boot.
- **Nested keys.** `__()` reads flat keys only: `{ "errors": { "notFound": "..." } }` is one phrase named `errors` holding an object, and the check above reports it as a plural phrase without categories. Only `__l()` and `__h()` follow such paths; keep phrase files flat.
- **Plural categories from two libraries.** `__n()` uses `make-plural`, the check uses the runtime's `Intl.PluralRules`. Both follow CLDR, but an old Node ICU can differ for rare languages.

## See also

- [Custom `Intl` service](../05-custom-intl-service.md)
- [Translating text](../01-translating-text.md)
- [Show counts with the right plural form](02-plural-forms.md)
- [Load phrases from your own source](04-load-phrases-from-your-own-source.md)
