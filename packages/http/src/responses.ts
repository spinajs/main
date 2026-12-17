import * as express from 'express';
import { HTTP_STATUS_CODE, HttpAcceptHeaders, DataTransformer, IResponseOptions } from './interfaces.js';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import _ from 'lodash';
import * as randomstring from 'randomstring';
import { __translate, __translateH, __translateL, __translateNumber } from '@spinajs/intl';
import { Templates } from '@spinajs/templates';
import { getFs } from '@spinajs/fs';
// NOTE: import the exception, not the `ServerError` *response* from './index.js'.
// That barrel import created the cycle interfaces -> responses -> index ->
// response-methods/badRequest -> interfaces, which blew up with
// "Cannot access 'Response' before initialization" whenever a module other
// than index.js (eg. server.js) was the entry point. `UnexpectedServerError`
// is mapped back to the ServerError response by __handle_error__ anyway.
import { UnexpectedServerError } from '@spinajs/exceptions';
import * as cs from 'cookie-signature';
import { loadedFastXmlParser, loadXmlBuilder } from './lazy-modules.js';
import { FIELD_NAME_PATTERN, strictHeader } from './headers.js';
import { isProblem, PROBLEM_CONTENT_TYPE } from './problem.js';
import { DeferredCapture, capturedJsonReply, responseCaptureOf } from './response-capture.js';
import type { CapturedJsonReply } from './response-capture.js';

const TRANSFORMER_HEADER_MAX_LENGTH = 256;
// RFC 9110 token: only such a name is repeated back in the 400 for an unknown transformer.

export function _setCoockies(res: express.Response, options?: IResponseOptions) {
  const cfg = DI.get(Configuration);
  if (!cfg) {
    throw new Error('Configuration service is not registered in DI container, cannot set coockies without configuration. Please register configuration service to use coockies in http responses');
  }



  // default coockie optiosn set in config for all cockies
  const opt = cfg.get<express.CookieOptions>('http.cookie.options', {});

  options?.Coockies?.forEach((c) => {
    let cookieValue = c.Value;

    if (c.Options.signed) {
      const secureKey = cfg.get<string>('http.cookie.secret');
      cookieValue = 's:' + cs.sign(cookieValue, secureKey);
    }

    res.cookie(c.Name, cookieValue, {
      ...opt,
      ...c.Options,

      // signed above in express's `s:` format: res.cookie's own signing throws without req.secret (a secretless parser)
      ...{
        signed: false,
      },
    });
  });
}

export function _setHeaders(res: express.Response, options?: IResponseOptions) {
  options?.Headers?.forEach((c) => {
    res.setHeader(c.Name, c.Value);
  });
}

/**
 * Sends data & sets proper header as json
 *
 * @param model - data to send
 * @param status - status code
 */
export function jsonResponse(model: any, options?: IResponseOptions) {
  return (_req: express.Request, res: express.Response) => {
    res.status(options?.StatusCode ? options?.StatusCode : HTTP_STATUS_CODE.OK);

    _setCoockies(res, options);
    _setHeaders(res, options);

    // Presence check, not truthiness: 0 / false / '' are valid JSON bodies and
    // must be sent. Only undefined / null mean "no body".
    if (model !== undefined && model !== null) {
      if (isProblem(model) && !res.get('Content-Type')) {
        res.type(PROBLEM_CONTENT_TYPE);
      }
      res.json(model);
    } else {
      res.json();
    }

    // Every JSON reply passes here: route results, error problems, transformers. See docs/http/26-idempotency.md.
    captureReply(res, model, options);
  };
}

// The reply is already sent: a throw here would reach the error handler and answer a second time.
function captureReply(res: express.Response, model: unknown, options?: IResponseOptions) {
  const capture = responseCaptureOf(res);
  if (!capture) {
    return;
  }
  const failed = (err: unknown) => DI.resolve(Log, ['http']).error({ error: err }, 'A response capture failed; the reply was sent but not captured');
  const read = () => capturedJsonReply(res, model, options?.Headers?.map((h) => h.Name));
  try {
    if (capture instanceof DeferredCapture) {
      // the headers are sent and can no longer change, so a later read gives the reply as sent
      let reply: CapturedJsonReply | null | undefined;
      capture.defer(() => {
        if (reply === undefined) {
          try {
            reply = read();
          } catch (err) {
            failed(err);
            reply = null;
          }
        }
        return reply;
      });
    } else {
      capture.capture(read());
    }
  } catch (err) {
    failed(err);
  }
}

/**
 * Sends data & sets proper header as json
 *
 * @param model - data to send
 * @param status - status code
 */
export function textResponse(model: any, options?: IResponseOptions) {
  return (_req: express.Request, res: express.Response) => {
    res.status(options?.StatusCode ? options?.StatusCode : HTTP_STATUS_CODE.OK);

    _setCoockies(res, options);
    _setHeaders(res, options);

    // Presence check, not truthiness: 0 / false / '' are valid bodies. Only
    // undefined / null end the response empty (and always terminate it —
    // otherwise a missing body on this fallback path hangs until timeout).
    if (model !== undefined && model !== null) {
      // the body is JSON even for a client that asked for text/plain, so it is labelled as JSON
      res.set('Content-Type', 'application/json');
      res.send(JSON.stringify(model));
    } else {
      res.end();
    }
  };
}

/**
 * Serializes data to an XML body. The payload should be a plain object graph;
 * arrays and scalars are wrapped under a `<response>` root so the output is a
 * single well-formed document.
 *
 * @param model - data to serialize
 * @param options - response options (status, headers, cookies)
 * @param xmlOptions - fast-xml-parser XMLBuilder options
 */
export function xmlResponse(model: any, options?: IResponseOptions, xmlOptions?: any) {
  return (req: express.Request, res: express.Response) => {
    const xml = loadedFastXmlParser();
    if (!xml) {
      // Called without a response's `execute`, which loads the builder first: send once it is loaded.
      loadXmlBuilder()
        .then(() => xmlResponse(model, options, xmlOptions)(req, res))
        .catch((err) => {
          if (req.next) {
            req.next(err);
            return;
          }
          // No error handler to hand it to, and a rejection here has no caller: log it, as the other async response failures do.
          DI.resolve(Log, ['http']).error({ error: err }, 'Cannot send xml response');
        });
      return;
    }

    res.status(options?.StatusCode ? options.StatusCode : HTTP_STATUS_CODE.OK);

    _setCoockies(res, options);
    _setHeaders(res, options);

    res.set('Content-Type', 'application/xml');

    const builder = new xml.XMLBuilder({ ignoreAttributes: false, ...xmlOptions });
    const payload = model !== null && typeof model === 'object' && !Array.isArray(model) ? model : { response: model };
    res.send(builder.build(payload));
  };
}

/**
 * Last resort when no template can answer, for example `serverError.pug` missing from a build that skipped
 * copy-static: `http.FatalTemplate` for an HTML client, plain text otherwise.
 */
function sendFatalPage(req: express.Request, res: express.Response, failure: Record<string, unknown>): void {
  const ticket = randomstring.generate(7);
  DI.resolve(Log, ['http']).error({ ...failure, ticket }, 'No html template could answer, sent the fatal page, ticket: ${ticket}');

  if (res.headersSent) {
    res.end();
    return;
  }

  const fatalTemplate = DI.get(Configuration)?.get<string>('http.FatalTemplate');
  res.status(HTTP_STATUS_CODE.INTERNAL_ERROR);

  if (fatalTemplate && req.accepts('html')) {
    res.set('Content-Type', 'text/html');
    res.send(fatalTemplate.replace('{ticket}', ticket));
  } else {
    res.set('Content-Type', 'text/plain');
    res.send(`Internal server error, ticket ${ticket}`);
  }
}

/**
 * Sends html response & sets proper header. If template is not avaible, handles proper error rendering.
 *
 * @param file - template file path
 * @param model - data passed to template
 * @param status - optional status code
 */
export function htmlResponse(file: string, model: any, options?: IResponseOptions) {
  return (req: express.Request, res: express.Response) => {
    if (!req.accepts('html')) {
      const f = getFs('__fs_http_response_templates__');
      f.download('serverError.pug')
        .then((file) => {
          httpResponse(
            {
              error: {
                message: 'invalid request content type',
                code: 400,
              },
            },
            file,
            {
              ...options,
              StatusCode: HTTP_STATUS_CODE.BAD_REQUEST,
            },
          )(req, res);
        })
        .catch((err) => sendFatalPage(req, res, { error: err, file: 'serverError.pug' }));

      return;
    }

    res.set('Content-Type', 'text/html');

    _setCoockies(res, options);
    _setHeaders(res, options);

    _render(file, model, options?.StatusCode ? options.StatusCode : HTTP_STATUS_CODE.OK).catch((err) => {
      const fs = getFs('__fs_http_response_templates__');
      fs.download('serverError.pug')
        // try to render server error response
        .then((serverErrorFile) => _render(serverErrorFile, { error: err }, HTTP_STATUS_CODE.INTERNAL_ERROR))
        .then(() => {
          DI.resolve(Log, ['http']).warn({ error: err, file }, 'Cannot render html file ${file}');
        })
        .catch((err2) => sendFatalPage(req, res, { error: err2, originalError: err, file }));
    });

    function _render(f: string, m: any, c: HTTP_STATUS_CODE) {
      const templateEngine = DI.get(Templates)!;

      return templateEngine.render(f, m).then((content) => {
        res.status(c ? c : HTTP_STATUS_CODE.OK);
        res.send(content);
      });
    }
  };
}

/**
 * Default response handling. Checks `Accept` header & matches proper response
 * For now its supports html & json responses
 *
 * @param model - data to send
 * @param code - status code
 * @param template - template to render without extension eg. `views/responses/ok`. It will try to match .pug, .xml or whatever to match response
 *                  to `Accept` header
 */
export function httpResponse(model: any, template: string, options?: IResponseOptions) {
  const cfg: Configuration | null = DI.get(Configuration);

  if(!cfg) {
    throw new Error('Configuration service is not registered in DI container, cannot send http response without configuration. Please register configuration service to use http responses');
  }

  const acceptedHeaders = cfg.get<HttpAcceptHeaders>('http.AcceptHeaders');
  const transformers = DI.resolve(Array.ofType(DataTransformer));

  // A repeated or oversized header names no transformer.
  const requestedTransformer = (req: express.Request, header: string) => strictHeader(req, header, { maxLength: TRANSFORMER_HEADER_MAX_LENGTH });

  const errorTransform = function (req: express.Request, res: express.Response) {
    const transformerName = req.headers['x-error-transform'] === undefined ? 'default-http-error-transform' : requestedTransformer(req, 'x-error-transform');
    return transform(req, res, transformerName);
  };

  const dataTransform = function (req: express.Request, res: express.Response) {
    return transform(req, res, requestedTransformer(req, 'x-data-transform'));
  }

  const transform = function (req: express.Request, res: express.Response, dataTransformer: string | undefined) {
    const transformer = dataTransformer === undefined ? undefined : transformers.find((t) => t.Type === dataTransformer);
    if (transformer) {
      jsonResponse(transformer.transform(model, req), options)(req, res);
    } else {
      jsonResponse(
        {
          error: {
            message: dataTransformer !== undefined && FIELD_NAME_PATTERN.test(dataTransformer) ? `invalid data transformer ${dataTransformer}` : 'invalid data transformer',
            code: HTTP_STATUS_CODE.BAD_REQUEST,
          },
        },
        {
          ...options,
          StatusCode: HTTP_STATUS_CODE.BAD_REQUEST,
        },
      )(req, res);
    }
  };

  const htmlBranch = (req: express.Request, res: express.Response) => {
    const fs = getFs('__fs_http_response_templates__');

    if (!fs) {
      throw new UnexpectedServerError('file provider __fs_http_response_templates__ not set. Pleas set response template file provider for html http default responses !');
    }

    fs.download(template)
      .then((file) => {
        htmlResponse(file, model, options)(req, res);
      })
      .catch((err) => {
        fs.download('serverError.pug')
          .then((file) => {
            DI.resolve(Log, ['http']).warn({ error: err, file: template }, 'Cannot render html file ${file}');
            // try to render server error response
            htmlResponse(
              file,
              { error: err },
              {
                ...options,
                StatusCode: HTTP_STATUS_CODE.INTERNAL_ERROR,
              },
            )(req, res);
          })
          .catch((err2) => sendFatalPage(req, res, { error: err2, originalError: err, file: template }));
      });
  };

  const jsonBranch = (req: express.Request, res: express.Response) => {
    if (options && options.StatusCode && options.StatusCode >= 400) {
      errorTransform(req, res);
    } else if (req.headers['x-data-transform']) {
      dataTransform(req, res);
    } else {
      jsonResponse(model, options)(req, res);
    }
  };

  return (req: express.Request, res: express.Response) => {
    // Offer the types the server is configured to produce, JSON first so a
    // wildcard / absent Accept (*/*) defaults to JSON rather than HTML. Explicit
    // client preferences (order / q-values) are still honored by req.accepts.
    const offered: string[] = [];
    if ((acceptedHeaders & HttpAcceptHeaders.JSON) === HttpAcceptHeaders.JSON) offered.push('json');
    if ((acceptedHeaders & HttpAcceptHeaders.HTML) === HttpAcceptHeaders.HTML) offered.push('html');
    if ((acceptedHeaders & HttpAcceptHeaders.XML) === HttpAcceptHeaders.XML) offered.push('xml');

    const best = offered.length ? req.accepts(offered) : false;

    if (best === 'html') {
      htmlBranch(req, res);
    } else if (best === 'json') {
      jsonBranch(req, res);
    } else if (best === 'xml') {
      xmlResponse(model, options)(req, res);
    } else if (req.accepts('text/plain')) {
      // Client accepts plain text (or the config offers nothing negotiable).
      textResponse(model, options)(req, res);
    } else {
      // Client explicitly asked for a media type the server can't produce.
      jsonResponse(
        { error: { message: 'Not Acceptable', code: HTTP_STATUS_CODE.NOT_ACCEPTABLE } },
        { ...options, StatusCode: HTTP_STATUS_CODE.NOT_ACCEPTABLE },
      )(req, res);
    }
  };
}
