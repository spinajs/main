import { HTTP_STATUS_CODE } from '../interfaces.js';
import { BadRequestResponse } from './badRequest.js';

/**
 * Internall response function.
 * Returns HTTP 405 METHOD NOT ALLOWED ERROR
 * @param err - error to send
 */

export class NotAllowed<T = any> extends BadRequestResponse<T> {
  protected _errorCode = HTTP_STATUS_CODE.NOT_ALLOWED;
  protected _template = 'not-allowed.pug';
}
