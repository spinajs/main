# `@Lang()` route argument

`@Lang()` injects the request language into a controller action parameter. Pass a list of languages to refuse every other one with `400 Bad Request`. Use it when the action itself needs the language, eg. to pick a document version or to store a user preference.

## How it works

1. `@Lang(allowedLanguages?)` calls `Route(Parameter('LangArgument', null, { allowedLanguages }))`. The route parameter gets `Type = 'LangArgument'` and `Options = { allowedLanguages }`.
2. On each call `extractRouteArgs()` in `@spinajs/http` resolves the handler with `DI.resolve('LangArgument')`, by name. Handlers run by `Priority`, higher first; `LangArgument` has none, so it counts as `0`.
3. `LangArgument.extract()` takes `req.storage.language`: the language [`IntlHttpMiddleware`](01-request-language.md) detected, or what a later middleware stored over it. It is the language templates and `guessLanguage()` see.
4. With an allow-list, a language outside it, the default one included, throws `InvalidArgument('Language not supported, allowed languages are en,pl')`, which `@spinajs/http` maps to `400`.
5. The language is passed to the action parameter.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Lang(allowedLanguages?: string[])` | Controller action parameter, typed `string` | `allowedLanguages`: the languages the action accepts; omitted means any language the middleware stored | Injects the request language, which is `intl.defaultLocale` when the request names none. Answers `400` for a language outside the list. |

`@Lang()` combines with any other parameter decorator on the same action (`@Query()`, `@Body()`, ...). It needs no `@spinajs/validation` schema: `LangArgument` does its own check and skips the schema step.

## Configuration

`@Lang()` reads no configuration. The middleware reads `intl.queryParameter` and `intl.defaultLocale`; see [Request language](01-request-language.md#configuration).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `@Lang()` argument handler | `@Injectable()` registers it under its class name `'LangArgument'`; singleton (no lifetime decorator). Resolved lazily with `DI.resolve('LangArgument')` the first time a route with `@Lang()` is called. | `LangArgument` (extends `RouteArgs` from `@spinajs/http`) | none shipped | Replace: `DI.register(MyArgument).as(LangArgument)`, last registration wins. Extend: subclass it and override `extract()`, call `super.extract()` for the default rules, set `Priority` to run before or after other arguments. |

Members a subclass uses:

| Member | Kind | Meaning |
| --- | --- | --- |
| `extract(callData, args, param, req)` | method | Returns `{ CallData, Args }`; `Args` is the value passed to the action. |
| `req.storage.language` | `string` | The language of the request. |
| `Priority` | public, optional number | Order among the action's argument handlers, higher first. |
| `param.Options.allowedLanguages` | `string[] \| undefined` | The list given to `@Lang()`. |

### LangArgument: custom implementation

Replace the handler when every `@Lang()` parameter needs another rule for its allow-list. To change which language a request has, change the middleware instead ([Custom language resolution](03-custom-language-resolution.md)): `@Lang()` follows it. This handler never answers `400`: for a language outside the list it takes the best match with `Accept-Language`, else the first one listed.

- Register it at startup, before the server handles requests: the first resolve caches the singleton.
- Every existing `@Lang()` parameter uses it; controllers do not change.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { BasePath, BaseController, Get, Ok, IRouteCall, IRouteParameter, Request } from '@spinajs/http';
import { Lang, LangArgument } from '@spinajs/intl-http';

@Injectable()
export class NearestLanguageArgument extends LangArgument {
  public async extract(callData: IRouteCall, args: unknown[], param: IRouteParameter<{ allowedLanguages?: string[] }>, req: Request) {
    const allowed = param.Options?.allowedLanguages;
    if (!allowed?.length || allowed.includes(req.storage.language)) {
      return super.extract(callData, args, param, req);
    }

    return { CallData: callData, Args: req.acceptsLanguages(...allowed) || allowed[0] };
  }
}

// `@Lang()` resolves 'LangArgument' by name; the last registration under that name wins.
DI.register(NearestLanguageArgument).as(LangArgument);

@BasePath('documents')
export class TermsController extends BaseController {
  // GET /documents/terms?lang=de with `Accept-Language: de-DE,de;q=0.9,en;q=0.8` gets the English terms.
  @Get()
  public terms(@Lang(['en', 'pl']) lang: string) {
    return new Ok({ url: `/static/terms.${lang}.pdf` });
  }
}
```

## Important behaviour

- **Default is checked against the allow-list:** with `intl.defaultLocale = 'pl'` and `@Lang(['en', 'de'])`, a request with no language answers `400`. Include the default locale in the list, or use a custom handler as above.
- **Same language as the rest of the request:** a subclass of `IntlHttpMiddleware` and a middleware with a higher `Order` change `@Lang()` too. The allow-list checks the language they store.
- **It needs a middleware:** an application that unregisters `IntlHttpMiddleware` without a replacement that sets `req.storage.language` gets `undefined` here, or `400` with an allow-list.
- **Case-sensitive allow-list:** `?lang=EN` fails `@Lang(['en'])` with `400`.
- **Input limits are the middleware's:** 2 to 5 characters, one value, plain cookie only; a cookie that is no language is ignored. See [Request language](01-request-language.md#important-behaviour).
- **Unregistered handler:** when `'LangArgument'` resolves to nothing, the call fails with `UnexpectedServerError` ("Route parameter not registered"). Importing `@spinajs/intl-http` registers it.

## Best practices

- List the languages you have content for in `@Lang([...])`; unlisted languages answer `400` instead of serving a fallback silently.
- Keep `intl.defaultLocale` inside every allow-list you use, or the default request gets a language the action does not support.
- Use `@Lang()` only when the action needs the value. For translating output, `guessLanguage()` and templates already have it.

## Patterns and antipatterns

```ts
// Don't: parse the language by hand. It skips the cookie and the x-lang header, and the 2-5 character check.
@Get()
public terms(@Query() lang: string) {
  return new Ok({ url: `/static/terms.${lang ?? 'en'}.pdf` });
}

// Do
@Get()
public terms(@Lang(['en', 'pl']) lang: string) {
  return new Ok({ url: `/static/terms.${lang}.pdf` });
}
```

## Examples

### Serve a localized document and refuse unknown languages

```ts sample
import '@spinajs/intl-http';
import { Lang } from '@spinajs/intl-http';
import { BasePath, BaseController, Get, Ok } from '@spinajs/http';

const PRIVACY_POLICY: Record<string, string> = {
  en: 'We store your e-mail address to send you invoices.',
  pl: 'Przechowujemy Twój adres e-mail, aby wysyłać Ci faktury.',
};

@BasePath('legal')
export class LegalController extends BaseController {
  // GET /legal/privacy?lang=pl    -> 200, Polish text
  // GET /legal/privacy            -> 200, text in intl.defaultLocale
  // GET /legal/privacy?lang=de    -> 400, "Language not supported, allowed languages are en,pl"
  // GET /legal/privacy?lang=german -> 400 from the middleware, value longer than 5 characters
  @Get()
  public privacy(@Lang(['en', 'pl']) lang: string) {
    return new Ok({ lang, text: PRIVACY_POLICY[lang] ?? PRIVACY_POLICY.en });
  }
}
```

## Related

- [Request language](01-request-language.md): the middleware that stores the language `@Lang()` injects.
- [Custom language resolution](03-custom-language-resolution.md): change the language of a request, for `@Lang()` too.
- [`@spinajs/http`](../http/README.md): `RouteArgs`, `Parameter()`, `Route()` and argument `Priority`.
- [`@spinajs/di`](../di/README.md): registering a class `.as()` another and resolving by name.
