import type express from 'express';
import { BadRequest } from '@spinajs/exceptions';

import { EntityTooLargeException, UnsupportedMediaTypeException } from './exceptions.js';

// The fields body-parser and http-errors set on the errors they raise.
interface IBodyParserError {
  type?: string;
  expose: boolean;
  status?: number;
  message: string;
}

function bodyParserFields(err: unknown): IBodyParserError | undefined {
  if (!(err instanceof Error)) {
    return undefined;
  }
  return {
    type: 'type' in err && typeof err.type === 'string' ? err.type : undefined,
    expose: 'expose' in err && err.expose === true,
    status: 'status' in err && typeof err.status === 'number' ? err.status : undefined,
    message: err.message,
  };
}

/**
 * The framework exception a body parser's refusal is answered as, so the error map answers it: a body over the limit
 * as `EntityTooLargeException`, an unsupported charset or encoding as `UnsupportedMediaTypeException`, anything else
 * the client sent wrong as `BadRequest`. Any other error is returned as it is.
 *
 * Parse and verify failures are returned as they are too: the global error answer replies to them with a fixed
 * message, as theirs quotes the body.
 */
export function bodyParserRefusal(err: unknown): unknown {
  const e = bodyParserFields(err);
  if (e?.type === 'entity.too.large') {
    return new EntityTooLargeException('request body is too large');
  }
  if (!e || e.type === 'entity.parse.failed' || e.type === 'entity.verify.failed' || !e.expose) {
    return err;
  }
  if (e.status === 413) {
    return new EntityTooLargeException('request body is too large');
  }
  if (e.status === 415) {
    return new UnsupportedMediaTypeException(e.message);
  }
  return new BadRequest(e.message);
}

/** Error middleware after the `http.middlewares` handlers: passes their body parsers' refusals on as {@link bodyParserRefusal} does. */
export function bodyParserErrors(): express.ErrorRequestHandler {
  return (err: unknown, _req, _res, next) => {
    next(bodyParserRefusal(err));
  };
}
