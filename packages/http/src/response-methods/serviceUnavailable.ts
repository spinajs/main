import { HTTP_STATUS_CODE } from '../interfaces.js';
import { Ok } from './ok.js';

/**
 * Returns HTTP 503 SERVICE UNAVAILABLE. Extends `Ok`, so an action declared `Ok<T>` may return it with the same body.
 * @param data - data to send
 */
export class ServiceUnavailable<T = any> extends Ok<T> {
  protected _errorCode = HTTP_STATUS_CODE.SERVICE_UNAVAILABLE;
  protected _template = 'service-unavailable.pug';
}
