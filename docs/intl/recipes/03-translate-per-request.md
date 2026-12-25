# Translate in the language of the current request

Code deep in the call stack (a mail builder, a validator, a template) needs the user's language, and passing it through every function is noise. Put the language into the async context once; `guessLanguage()` reads it anywhere below, and the `__translate*` helpers turn it into bound translators.

## When to use

- An HTTP action, a queue job or a socket handler works for one user, in that user's language.
- Several services translate while handling one request and should agree on the language.
- Code shared by HTTP and background jobs must not care where the language came from.

## What you need

- Packages: `@spinajs/intl`, `@spinajs/di` (plus the setup from [Translate your app into several languages](01-translate-your-app.md))
- In an HTTP app: `@spinajs/intl-http`, which detects the language for you. See [Request language](../../intl-http/01-request-language.md).

## Steps

1. **HTTP:** import `@spinajs/intl-http`. Its `IntlHttpMiddleware` reads the language from the `lang` query parameter, the `lang` cookie or the `x-lang` header (the name comes from `intl.queryParameter`), falls back to `intl.defaultLocale`, and stores it in `req.storage.language`. The action runs inside that store. Skip to step 3.
2. **Outside HTTP:** open the store yourself. Resolve `AsyncLocalStorage` from DI and run the work inside `storage.run({ language }, fn)`. Everything awaited inside sees the language.
3. Where you translate, call `guessLanguage()` and pass the result to `Intl` or to a bound helper: `__translate(lang)` for `__()`, `__translateNumber(lang)` for `__n()`.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IIntlAsyncStorage, Intl, __translate, __translateNumber, defaultLanguage, guessLanguage } from '@spinajs/intl';

interface DigestJob {
  email: string;
  name: string;
  language: string;
  unread: number;
}

// Knows nothing about jobs or requests: the language comes from the async context.
function buildDigest(name: string, unread: number) {
  const lang = guessLanguage();
  const __ = __translate(lang);
  const __n = __translateNumber(lang);

  return {
    subject: __('Your daily digest'),
    body: `${__('Hello %s', name)}\n${__n('%d new messages', unread)}`,
  };
}

function supportedLanguage(requested: string): string {
  const supported = DI.get(Configuration)!.get<string[]>('intl.locales');
  return supported.includes(requested) ? requested : defaultLanguage();
}

async function runDigestJob(job: DigestJob) {
  const storage = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IIntlAsyncStorage>;

  return storage.run({ language: supportedLanguage(job.language) }, async () => {
    return { to: job.email, ...buildDigest(job.name, job.unread) };
  });
}

async function main() {
  await DI.resolve(Intl);

  const mails = await Promise.all([
    runDigestJob({ email: 'anna@example.com', name: 'Anna', language: 'pl', unread: 3 }),
    runDigestJob({ email: 'john@example.com', name: 'John', language: 'en', unread: 1 }),
  ]);

  // Both jobs run at once and each keeps its own language.
  console.log(mails);
}

main();
```

## How it works

1. `guessLanguage(lang?)` returns `lang` when you pass one.
2. Otherwise it calls `DI.get(AsyncLocalStorage)` and returns `getStore().language` when an instance and a language exist.
3. Otherwise it returns `intl.defaultLocale` (`'en'` when the key is missing).
4. `__translate(lang)` returns a function that calls `Intl.__({ phrase, locale: lang }, ...args)`; `__translateNumber(lang)` does the same for `__n()`. Both resolve `Intl` on every call, so a replaced `Intl` serves them too.

The store is per async context, so concurrent requests and jobs never see each other's language. This is what makes it safe, unlike setting `Intl.CurrentLocale`. See [Request language](../04-request-language.md) for the details.

```mermaid
sequenceDiagram
  participant Entry as HTTP middleware or job runner
  participant ALS as AsyncLocalStorage (DI singleton)
  participant Code as Your service
  participant Intl
  Entry->>ALS: run({ language: 'pl' }, work)
  ALS->>Code: work()
  Code->>Code: guessLanguage() returns 'pl'
  Code->>Intl: __({ phrase, locale: 'pl' })
  Intl-->>Code: translated text
```

## Variations

- **Read the language in a controller action.** `@Lang()` from `@spinajs/intl-http` injects the detected language as an argument, and `@Lang(['en', 'pl'])` answers 400 for any other language. See [`@Lang()` route argument](../../intl-http/02-lang-route-argument.md).
- **Templates in the request language.** `@spinajs/templates` renders with `guessLanguage()` when you pass no language; the Pug engine, for one, gives the template `__` and `__n` bound to that language with these same helpers. See [Rendering templates](../../templates/01-rendering-templates.md).
- **Translated database rows.** With `@spinajs/intl-orm`, `IntlQueryMiddleware` translates selects of models with `@Translate()` columns to `guessLanguage()`. See [Automatic translation](../../intl-orm/04-automatic-translation.md).
- **A known language wins.** `guessLanguage(user.language)` returns the argument as given and skips the store; use it when the recipient is not the caller, such as a mail to another user.

## Pitfalls

- **`Intl.__()` and the global `__()` ignore the store.** They use `CurrentLocale`. Only `guessLanguage()` reads the request language: pass its result on.
- **A store created with `new AsyncLocalStorage()`.** `guessLanguage()` reads the instance registered in DI. Get it with `DI.resolve(AsyncLocalStorage)`.
- **An unchecked language.** `IntlHttpMiddleware` accepts any 2 to 5 character value and `guessLanguage()` returns what it finds; neither checks `intl.locales`. `__()` and `__n()` fall back to the `CurrentLocale` table. To choose another language, check against `intl.locales` as `supportedLanguage()` does.
- **Setting `CurrentLocale` instead.** It is one value for the whole process: two concurrent requests overwrite each other.

## See also

- [Request language](../04-request-language.md)
- [`@spinajs/intl-http`](../../intl-http/README.md)
- [Custom language resolution](../../intl-http/03-custom-language-resolution.md)
- [Show counts with the right plural form](02-plural-forms.md)
