# @spinajs/intl

For editing this package. Behaviour and API: [docs/intl/README.md](../../docs/intl/README.md). The HTTP, template, ORM
and Electron packages build on it: a changed fallback or merge order changes text the user sees and no error is raised.

## Test

From `packages/intl`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/localisation.test.ts --grep "<name>" --bail`.

## Invariants

- **The last value of a phrase wins**, between sources and between files: `_.merge(loaded, new)` in
  `SpineJsInternationalizationFromJson.resolve()` and in both sources of `sources.ts`. Swapping the arguments in one
  place changes which text an application shows.
- **`index.ts` is also the browser entry.** Code that reads files (`sources.ts`) and the configuration schema, which the
  browser entry of `configuration` cannot register, are exported by `index.node.ts` only. Keep the `typeof AsyncLocalStorage` check in `guessLanguage()`: a bundle has no such class.
- **`guessLanguage()` uses `DI.get(AsyncLocalStorage)`, not `resolve`**: it reads the store and never creates one.
- **Only `guessLanguage()` reads the request language.** `__()` and `__n()` use `CurrentLocale` for a string phrase.
- **`make-plural` keys regions as `pt_PT`** and has no `en-US`: a plural rule is looked up through `_pluralRule`.

## Where a change reaches further

- **`IIntlAsyncStorage` is a contract:** `intl-http` writes `language`, `IntlQueryMiddleware` of `intl-orm` reads both fields itself.
- **The class name `Intl` is the DI key.** `packages/electron` declares its own `Intl` on the same key for the renderer.
- **The `__translate*` helpers** become `__`, `__n`, `__l` and `__h` in `templates-pug` and `templates-handlebars`
  (MJML renders through Handlebars): another signature breaks template files that no compiler checks.
- **`DbTranslationSource` in `intl-orm`** extends `TranslationSource` and relies on running after the file sources.
