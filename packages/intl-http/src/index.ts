import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { _try_check_arg, _is_string, _between } from '@spinajs/util';
import { appendVary, ServerMiddleware, Request as sRequest, Route, Parameter, RouteArgs, IRouteCall, IRouteParameter } from '@spinajs/http';
import type { IMiddlewareContext, IReplyContext } from '@spinajs/http';

export * from './schema.js';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    language: string;
  }
}

// RFC 5646 in its common shape: a 2-3 letter language, then subtags. `_` is taken for `-` (`pt_BR`).
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

export function Lang(allowedLanguages?: string[]) {
  return Route(Parameter('LangArgument', null, { allowedLanguages }));
}

@Injectable()
export class LangArgument extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter<{ allowedLanguages?: string[] }>, req: sRequest) {
    const language = req.storage.language;
    const allowed = param.Options?.allowedLanguages;

    if (allowed && !allowed.includes(language)) {
      throw new InvalidArgument(`Language not supported, allowed languages are ${allowed.join(',')}`);
    }

    return { CallData: callData, Args: language };
  }
}

@Injectable(ServerMiddleware)
export class IntlHttpMiddleware extends ServerMiddleware {
  @Config('intl.queryParameter')
  protected LangQueryParameter!: string;

  @Config('intl.defaultLocale')
  protected defaultLocale!: string;

  @Config('intl.http.vary')
  protected Vary!: boolean;

  protected varyFields?: string[];

  constructor() {
    super();
    this.Order = 1;
  }

  public onBefore({ req, storage }: IMiddlewareContext): void {
    storage.language = this.detectLanguage(req as sRequest);
  }

  /**
   * `Content-Language` when the language is a language tag and the answer set none, and, unless `intl.http.vary` is
   * false, `Vary` on the request headers {@link varyHeaders} names.
   */
  public onAfter({ res, response, storage }: IReplyContext): void {
    const contentLanguage = this.contentLanguageOf(storage.language);
    if (contentLanguage && !res.hasHeader('Content-Language') && !response.headers.some((h) => h.Name.toLowerCase() === 'content-language')) {
      res.setHeader('Content-Language', contentLanguage);
    }
    if (this.Vary) {
      appendVary(res, response, (this.varyFields ??= this.varyHeaders()));
    }
  }

  /**
   * The request headers {@link detectLanguage} reads, for `Vary`: the cookie and the `x-<name>` header. A subclass that
   * reads more (`Accept-Language`) adds them here. Called once, on the first reply.
   */
  protected varyHeaders(): string[] {
    return ['Cookie', `X-${this.LangQueryParameter.charAt(0).toUpperCase()}${this.LangQueryParameter.slice(1)}`];
  }

  /**
   * The language of the request: query, cookie, then `x-<name>` header, else `intl.defaultLocale`. A value
   * that is not 2 to 5 characters throws InvalidArgument in the query and the header, and is ignored in the cookie.
   */
  protected detectLanguage(req: sRequest): string {
    const name = this.LangQueryParameter;
    const language = _is_string(_between(2, 5));
    const cookie: unknown = req.cookies?.[name];
    // another application on the domain may use the name for a cookie of its own
    const remembered = cookie && _try_check_arg(language)(cookie)[0] ? cookie : undefined;
    const lang: unknown = req.query[name] || remembered || req.headers[`x-${name}`.toLowerCase()];
    return lang ? language(lang, 'lang parameter') : this.defaultLocale;
  }

  /** The language as a `Content-Language` value, or undefined when it is no language tag (a header must never fail). */
  private contentLanguageOf(language: string | undefined): string | undefined {
    const tag = language?.replace(/_/g, '-');
    return tag !== undefined && LANGUAGE_TAG.test(tag) ? tag : undefined;
  }
}
