import express from 'express';
import type cookieParser from 'cookie-parser';
import { BadRequest } from '@spinajs/exceptions';

export type BodyParserKind = 'json' | 'urlencoded' | 'text' | 'cookies';

interface IParserSwitch {
  /** Default true. */
  enabled?: boolean;
}

export type JsonBodyParserOptions = IParserSwitch & NonNullable<Parameters<typeof express.json>[0]>;
export type UrlencodedBodyParserOptions = IParserSwitch & NonNullable<Parameters<typeof express.urlencoded>[0]>;
export type TextBodyParserOptions = IParserSwitch & NonNullable<Parameters<typeof express.text>[0]>;
export type CookieParserOptions = IParserSwitch & cookieParser.CookieParseOptions;

/** `http.bodyParsers`: options of the built-in parsers, passed on to express / cookie-parser. */
export interface IBodyParsersConfiguration {
  json?: JsonBodyParserOptions;
  urlencoded?: UrlencodedBodyParserOptions;
  text?: TextBodyParserOptions;
  cookies?: CookieParserOptions;
}

const DEFAULTS: Required<IBodyParsersConfiguration> = {
  json: { limit: '5mb' },
  urlencoded: { extended: true },
  text: { type: ['application/xml', 'text/xml', 'application/*+xml'], limit: '5mb' },
  cookies: {},
};

/** The shipped defaults of one parser with `http.bodyParsers.<kind>` merged over them. */
export function effectiveParserOptions<K extends BodyParserKind>(config: IBodyParsersConfiguration | undefined, kind: K): Required<IBodyParsersConfiguration>[K] {
  return { ...DEFAULTS[kind], ...(config?.[kind] ?? {}) };
}

// The key as text, or an escape of one of its characters; no other body needs the walk of hasOwnProto()
const PROTO_TRACES = ['__proto__', '\\u005', '\\u006', '\\u007'];

/** Whether an object at any depth has an own key `__proto__`. Not recursive: JSON.parse accepts any depth. */
function hasOwnProto(body: unknown): boolean {
  const pending = new Set<unknown>([body]);
  for (const value of pending) {
    if (typeof value !== 'object' || value === null) continue;
    if (Object.hasOwn(value, '__proto__')) return true;
    for (const child of Object.values(value)) pending.add(child);
  }
  return false;
}

/**
 * `express.json()` that keeps the bytes in `req.rawBody` before the configured `verify` runs, and refuses a body with
 * an own key `__proto__`: `Object.assign(this, body)` would replace the prototype of the instance.
 */
export function jsonParser(options: JsonBodyParserOptions): express.RequestHandler {
  const { enabled: _enabled, ...rest } = options;
  const suspects = new WeakSet<object>();
  const parse = express.json({
    ...rest,
    // @RawBody() and webhook signature checks need the unmodified bytes
    verify: (req, res, buf, encoding) => {
      (req as typeof req & { rawBody?: Buffer }).rawBody = buf;
      if (encoding !== 'utf-8' || PROTO_TRACES.some((trace) => buf.includes(trace))) suspects.add(req);
      options.verify?.(req, res, buf, encoding);
    },
  });
  return (req, res, next) =>
    parse(req, res, (err?: unknown) => next(err ?? (suspects.has(req) && hasOwnProto(req.body) ? new BadRequest('a JSON body must not have a key __proto__') : undefined)));
}

export function urlencodedParser(options: UrlencodedBodyParserOptions): express.RequestHandler {
  const { enabled: _enabled, ...rest } = options;
  return express.urlencoded(rest);
}

export function textParser(options: TextBodyParserOptions): express.RequestHandler {
  const { enabled: _enabled, ...rest } = options;
  return express.text(rest);
}
