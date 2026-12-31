# @spinajs/intl-http

For editing this package. Behaviour and API: [docs/intl-http/README.md](../../docs/intl-http/README.md). The middleware
runs on every request: a throw in the wrong hook turns good answers into errors, a missing `Vary` makes a shared cache
serve one visitor's language to another.

## Test

From `packages/intl-http`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/intl.http.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. The tests start a real `HttpServer` on a free port; no other service.

## Invariants

- **`Order` 1 stays after `CookieParserMiddleware` (0.5)**, or the language cookie is never seen.
- **`onAfter` never throws.** The language is the client's text: `contentLanguageOf()` sends only a language tag, and
  another value gives no header. A throw there replaces the finished answer with an error.
- **`varyHeaders()` names every request header `detectLanguage()` reads.** Change them together. It is called once, so
  it cannot depend on the request.
- **An answer's own `Vary` is joined, not replaced**, and `*` stays alone.
- **`'LangArgument'` in `Lang()` is the class name, the DI key of the route argument.** Renaming the class breaks it.
- **`detectLanguage`, `varyHeaders`, `LangQueryParameter`, `defaultLocale` and `Vary` are the API of subclasses**
  (`docs/intl-http/03-custom-language-resolution.md`).

## Where a change reaches further

- **`storage.language`** is read by `guessLanguage()` in `intl`, and through it by `__()` in templates and by
  `intl-orm`: the selects of translated models, and the language a row that holds none is saved in.
- The key `intl.queryParameter` belongs to `intl`; only `intl.http.*` is declared here.

## Old patterns

Do not copy or extend them: `LangArgument` detects the language again instead of reading `req.storage.language`, so
change `extractLanguageFromRequest()` and `_validate()` for both classes; `onAfter` joins `Vary` by hand, where
`appendVary()` of `@spinajs/http` does it.
